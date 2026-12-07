#!/usr/bin/env python3
"""build_site.py <store.duckdb> <out_dir> [--tz ZONE] [--title TITLE]

Reads one slurmsnap store (read-only) and writes a self-contained, file://-browsable
web site that analyses the snapshot: ten HTML pages, data/*.js extracts, assets.

Rules followed (store docs §11): read core and meta only, start from latest_ views,
check meta.schema_version major = 1, treat NULL per meta.column_catalog.null_means,
timestamps are UTC, never parse raw/_printed, never merge sources into one table.
"""
from __future__ import annotations

import argparse
import calendar
import datetime as dt
import json
import math
import re
import shutil
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import duckdb
import jinja2

HERE = Path(__file__).resolve().parent
TEMPLATES = HERE / "templates"
STATIC = HERE / "static"
VENDOR = HERE / "vendor"

SCHEMA_MAJOR = 1
SIZE_BUDGET_BYTES = 40 * 1024 * 1024
JOBS_SPLIT_BYTES = 20 * 1024 * 1024

SOURCES = [
    "squeue", "scontrol-job", "sprio", "sshare", "sacct", "scontrol-node",
    "scontrol-partition", "scontrol-reservation", "scontrol-config",
    "sacctmgr-assoc", "sacctmgr-qos",
]

# Parent table per source: used for the row-count check against item_count (§9.3).
PARENT_TABLE = {
    "squeue": "squeue_job", "scontrol-job": "scontrol_job", "sprio": "sprio_priority",
    "sshare": "sshare_share", "scontrol-node": "scontrol_node",
    "scontrol-partition": "scontrol_partition", "scontrol-reservation": "scontrol_reservation",
    "sacctmgr-qos": "sacctmgr_qos", "sacctmgr-assoc": "sacctmgr_assoc",
    "sacct": "sacct_job", "scontrol-config": "scontrol_config",
}
COUNT_CHECK_SOURCES = [
    "squeue", "sprio", "sshare", "scontrol-node", "scontrol-partition",
    "scontrol-reservation", "sacctmgr-qos", "sacctmgr-assoc", "scontrol-job",
]

# Fixed categorical orders (design §8).
STATE_ORDER = ["PENDING", "RUNNING", "COMPLETING", "COMPLETED", "CANCELLED", "FAILED",
               "TIMEOUT", "OUT_OF_MEMORY", "PREEMPTED", "other"]
FACTOR_ORDER = ["partition", "qos", "fair_share", "age", "job_size", "assoc", "site"]

# page slug -> (file, title, sources used, data files, page script)
PAGES = [
    ("index", "index.html", "Overview",
     ["squeue", "scontrol-job", "scontrol-node", "scontrol-partition", "scontrol-config", "sprio"],
     ["manifest", "files", "derived_queue_summary", "derived_capacity", "config", "partitions"],
     "overview.js"),
    ("priority", "priority.html", "Priority Explorer",
     ["sprio", "squeue", "scontrol-job", "scontrol-partition", "sacctmgr-qos", "scontrol-config"],
     ["manifest", "sprio", "derived_rank", "partitions", "qos", "config"], "priority.js"),
    ("job", "job.html", "Job Inspector",
     ["squeue", "scontrol-job", "sprio", "sshare", "sacctmgr-assoc", "sacctmgr-qos",
      "scontrol-partition", "scontrol-node", "scontrol-reservation", "sacct"],
     ["manifest", "jobs", "sprio", "derived_rank", "sshare_users", "sshare_accounts", "assoc", "qos",
      "partitions", "nodes", "reservations", "sacct_jobs", "sacct_steps_summary",
      "derived_usage_vs_limits", "derived_array", "files"], "inspector.js"),
    ("queue", "queue.html", "Queue Explorer", ["squeue", "scontrol-job"],
     ["manifest", "jobs", "derived_array"], "queue.js"),
    ("partitions", "partitions.html", "Partitions",
     ["scontrol-partition", "scontrol-node", "squeue", "sprio", "scontrol-reservation", "sacctmgr-qos"],
     ["manifest", "partitions", "nodes", "derived_partition_queue", "sprio", "derived_rank",
      "reservations", "qos"], "partitions.js"),
    ("fairshare", "fairshare.html", "Fair Share & Accounts", ["sshare", "squeue", "sprio", "scontrol-config"],
     ["manifest", "sshare_accounts", "sshare_users", "sprio", "config", "derived_partition_queue", "derived_user_jobs"], "fairshare.js"),
    ("shares", "shares.html", "Association Shares", ["sacctmgr-assoc", "sshare"],
     ["manifest", "assoc_tree", "assoc_tree_rows"], "shares.js"),
    ("qos", "qos.html", "QOS & Limits", ["sacctmgr-qos", "sacctmgr-assoc", "scontrol-partition", "squeue"],
     ["manifest", "qos", "assoc", "partitions", "derived_usage_vs_limits"], "qos.js"),
    ("nodes", "nodes.html", "Nodes & Resources",
     ["scontrol-node", "scontrol-reservation", "squeue", "scontrol-job", "scontrol-partition"],
     ["manifest", "nodes", "reservations", "derived_capacity", "derived_fit_groups", "partitions"],
     "nodes.js"),
    ("history", "history.html", "Recent History", ["sacct", "squeue"],
     ["manifest", "sacct_jobs", "sacct_steps_summary", "derived_queue_summary", "files"], "history.js"),
    ("config", "config.html", "Configuration & Provenance", ["scontrol-config"],
     ["manifest", "config", "files"], "config.js"),
]

PINNED_CONFIG_KEYS = [
    "PriorityType", "PriorityWeightAge", "PriorityWeightAssoc", "PriorityWeightFairShare",
    "PriorityWeightJobSize", "PriorityWeightPartition", "PriorityWeightQOS", "PriorityWeightTRES",
    "PriorityMaxAge", "PriorityDecayHalfLife", "PriorityCalcPeriod", "PriorityFavorSmall",
    "PriorityFlags", "FairShareDampeningFactor", "SchedulerType", "SchedulerParameters",
    "PreemptType", "PreemptMode", "PreemptParameters", "PreemptExemptTime",
    "AccountingStorageEnforce", "EnforcePartLimits", "SelectType", "SelectTypeParameters",
    "DefMemPerCPU", "MaxJobCount", "MaxArraySize", "TopologyPlugin", "GresTypes",
]

ISSUE_CODE_TEXT = {
    "missing_field": "a field the schema knows was absent from the file, so its column is NULL in every row (not in this file)",
    "unparsed_value": "a value did not match its column's parser and is NULL; raw keeps the text",
    "missing_key": "a row had no key; it is in raw only",
    "key_conflict": "a row repeated a key; it is in raw only",
    "blanked_field": "sprio's snapshot script emptied a column after sprio crashed on it",
    "unmapped_field": "Slurm printed a field the schema does not map; it is in raw only",
    "nonzero_exit": "the Slurm command exited non-zero; the file is skipped by the views",
    "header_warning": "the Slurm command printed a warning; the file is still usable",
    "empty_collection": "a source that should have items had none (idle cluster or failed query)",
    "ingest_failed": "the transaction was rolled back; the file has no core rows",
}


# --------------------------------------------------------------------------- helpers

def log(msg: str = "") -> None:
    print(msg, flush=True)


def to_epoch(d: dt.datetime) -> int:
    return calendar.timegm(d.timetuple())


def jsonable(v):
    """Convert DuckDB Python values to JSON-safe values. Timestamps become epoch seconds (UTC)."""
    if v is None or isinstance(v, (bool, int, str)):
        return v
    if isinstance(v, float):
        if not math.isfinite(v):
            return None
        if v.is_integer() and abs(v) < 2**53:
            return int(v)
        return float(f"{v:.7g}")
    if isinstance(v, dt.datetime):
        return to_epoch(v)
    if isinstance(v, dt.date):
        return to_epoch(dt.datetime(v.year, v.month, v.day))
    if isinstance(v, (list, tuple)):
        return [jsonable(x) for x in v]
    if isinstance(v, dict):
        return {k: jsonable(x) for k, x in v.items()}
    if hasattr(v, "__float__"):
        f = float(v)
        return f if math.isfinite(f) else None
    return str(v)


class Store:
    def __init__(self, path: str):
        self.con = duckdb.connect(path, read_only=True)

    def rows(self, sql: str, params=(), drop_nulls: bool = False) -> list[dict]:
        cur = self.con.execute(sql, params)
        cols = [d[0] for d in cur.description]
        out = []
        for r in cur.fetchall():
            if drop_nulls:
                out.append({c: jsonable(v) for c, v in zip(cols, r) if v is not None})
            else:
                out.append({c: jsonable(v) for c, v in zip(cols, r)})
        return out

    def one(self, sql: str, params=()):
        r = self.con.execute(sql, params).fetchone()
        return None if r is None else jsonable(r[0])

    def scalar_rows(self, sql: str, params=()) -> list[tuple]:
        return [tuple(jsonable(v) for v in r) for r in self.con.execute(sql, params).fetchall()]


def dumps(obj) -> str:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


COLUMNAR_MIN_ROWS = 200


def encode_columnar(rows: list[dict]) -> dict:
    """Column-oriented encoding of a list of records. Each column is the smallest of:
    a dense list (null for missing), a sparse {i, v} pair, or a dictionary-coded {d, v} / {d, i, v}.
    Decoded back to a list of objects by SLURMSNAP.decode (site.js) and decode_columnar (Python)."""
    n = len(rows)
    keys: list[str] = []
    seen = set()
    for r in rows:
        for k in r:
            if k not in seen:
                seen.add(k)
                keys.append(k)
    cols = {}
    for k in keys:
        vals = [r.get(k) for r in rows]
        nnull = sum(1 for v in vals if v is None)
        cands = []
        dense = dumps(vals)
        cands.append((len(dense), vals))
        if nnull:
            idx = [i for i, v in enumerate(vals) if v is not None]
            sv = [vals[i] for i in idx]
            sparse = {"i": idx, "v": sv}
            cands.append((len(dumps(sparse)), sparse))
        else:
            idx, sv = None, vals
        # dictionary coding for repeated strings / lists / dicts
        if any(isinstance(v, (str, list, dict)) for v in sv):
            codes: dict[str, int] = {}
            d = []
            coded = []
            for v in sv:
                if v is None:
                    coded.append(None)
                    continue
                key = v if isinstance(v, str) else dumps(v)
                c = codes.get(key)
                if c is None:
                    c = codes[key] = len(d)
                    d.append(v)
                coded.append(c)
            if len(d) < len(sv):
                dct = {"d": d, "v": coded}
                if idx is not None:
                    dct["i"] = idx
                cands.append((len(dumps(dct)), dct))
        cands.sort(key=lambda c: c[0])
        cols[k] = cands[0][1]
    return {"n": n, "cols": cols}


def decode_columnar(c: dict) -> list[dict]:
    n = c["n"]
    rows = [{} for _ in range(n)]
    for k, col in c["cols"].items():
        if isinstance(col, list):
            for i, v in enumerate(col):
                if v is not None:
                    rows[i][k] = v
        elif "d" in col:
            d = col["d"]
            if "i" in col:
                for i, v in zip(col["i"], col["v"]):
                    rows[i][k] = d[v]
            else:
                for i, v in enumerate(col["v"]):
                    if v is not None:
                        rows[i][k] = d[v]
        else:
            for i, v in zip(col["i"], col["v"]):
                rows[i][k] = v
    return rows


# --------------------------------------------------------------------------- association share tree

# Slurm's "Fairshare=parent" marker. How sacctmgr's JSON carries it is unverified (DESIGN_UPDATES entry J);
# a share at or above this value is never summed.
SHARES_PARENT_SENTINEL = 2147483647


def assoc_tree_rows(assoc_rows: list[dict], qos_by_id: dict | None = None, norm_by_id: dict | None = None):
    """The accounting tree with the site's share arithmetic (Association Shares page).

    assoc_rows: one dict per association with cluster, assoc_id, item_no, account, user_name, partition,
    parent_account, shares_raw (core.latest_sacctmgr_assoc), in any order.
    qos_by_id: {assoc_id: [qos names in ord order]}; norm_by_id: {assoc_id: sshare shares_normalized}.

    Parent of an account row: the account row of the same cluster named by parent_account. Parent of a user row:
    the account row of the same cluster with the same account. A row with neither is a root. Depth is unbounded.
    level_total = sum of shares_raw over the rows sharing a parent (roots: over the roots of the cluster);
    local_frac = shares_raw / level_total; global_frac = product of local_frac from the root down.
    A NULL share (or the "parent" sentinel) is never read as a number: its sibling group has no total, and every
    fraction in that group and below it is None.

    Returns (rows in depth-first order with siblings by item_no, qos_lists, summary)."""
    qos_by_id = qos_by_id or {}
    norm_by_id = norm_by_id or {}
    src = sorted(assoc_rows, key=lambda r: (r.get("item_no") is None, r.get("item_no") or 0, r.get("assoc_id") or 0))
    nodes = []
    acct_index: dict[tuple, dict] = {}
    duplicate_accounts = 0
    for r in src:
        sh = r.get("shares_raw")
        n = {"id": r["assoc_id"], "cluster": r.get("cluster"), "account": r.get("account"), "user": r.get("user_name"),
             "partition": r.get("partition"), "parent_account": r.get("parent_account"), "shares_raw": sh,
             "parent_share": sh is not None and sh >= SHARES_PARENT_SENTINEL, "kids": [], "up": None}
        n["valid"] = sh is not None and not n["parent_share"]
        nodes.append(n)
        if n["user"] is None:
            key = (n["cluster"], n["account"])
            if key in acct_index:
                duplicate_accounts += 1
            else:
                acct_index[key] = n
    unresolved = 0
    for n in nodes:
        if n["user"] is not None:
            par = acct_index.get((n["cluster"], n["account"]))
            if par is None:
                unresolved += 1
        elif n["parent_account"] is not None:
            par = acct_index.get((n["cluster"], n["parent_account"]))
            if par is None or par is n:
                par = None
                unresolved += 1
        else:
            par = None
        n["up"] = par
        if par is not None:
            par["kids"].append(n)
    roots = [n for n in nodes if n["up"] is None]

    def group_total(group):
        return sum(g["shares_raw"] for g in group) if all(g["valid"] for g in group) else None

    def place(n, depth, total, parent_global):
        n["depth"] = depth
        n["level_total"] = total
        if total is None or not n["valid"]:
            n["local_frac"] = None
        else:
            n["local_frac"] = (n["shares_raw"] / total) if total else 0.0
        n["global_frac"] = None if (n["local_frac"] is None or parent_global is None) else parent_global * n["local_frac"]

    order = []
    seen = set()

    def walk(start):
        stack = [start]
        while stack:
            n = stack.pop()
            if id(n) in seen:
                continue
            seen.add(id(n))
            order.append(n)
            total = group_total(n["kids"])
            for k in n["kids"]:
                place(k, n["depth"] + 1, total, n["global_frac"])
            stack.extend(reversed(n["kids"]))

    root_groups: dict = {}
    for n in roots:
        root_groups.setdefault(n["cluster"], []).append(n)
    for group in root_groups.values():
        total = group_total(group)
        for n in group:
            place(n, 0, total, 1.0)
    for n in roots:
        walk(n)
    # rows on a parent cycle are reachable from no root: break each cycle at its first row and show it as a root
    cycles = 0
    for n in nodes:
        if id(n) not in seen:
            cycles += 1
            n["up"]["kids"].remove(n)
            n["up"] = None
            roots.append(n)
            place(n, 0, group_total([n]), 1.0)
            walk(n)
    for n in reversed(order):  # children come after their parent in depth-first order
        n["n_users"] = sum(1 if k["user"] is not None else k["n_users"] for k in n["kids"])

    qos_lists: list[list] = []
    qos_index: dict[tuple, int] = {}
    rows = []
    groups_checked = groups_bad = 0
    norm_joinable = norm_agree = 0
    for n in order:
        ql = tuple(qos_by_id.get(n["id"]) or ())
        qi = qos_index.get(ql)
        if qi is None:
            qi = qos_index[ql] = len(qos_lists)
            qos_lists.append(list(ql))
        norm = norm_by_id.get(n["id"])
        if n["up"] is not None and norm is not None and n["local_frac"] is not None:
            norm_joinable += 1
            norm_agree += abs(n["local_frac"] - norm) < 1e-6
        if n["kids"]:
            total = group_total(n["kids"])
            if total:
                groups_checked += 1
                groups_bad += abs(sum(k["local_frac"] for k in n["kids"]) - 1.0) > 1e-9
        o = {"id": n["id"], "parent": n["up"]["id"] if n["up"] is not None else None, "depth": n["depth"],
             "account": n["account"], "user": n["user"], "partition": n["partition"], "shares_raw": n["shares_raw"],
             "level_total": n["level_total"], "local_frac": n["local_frac"], "global_frac": n["global_frac"],
             "n_users": n["n_users"] if n["user"] is None else None, "qos": qi, "norm_sshare": norm,
             "parent_share": True if n["parent_share"] else None}
        rows.append({k: v for k, v in o.items() if v is not None})

    top = [k for n in roots for k in n["kids"]] or roots
    below = [n["global_frac"] for n in order if n["depth"] >= 1 and n["global_frac"] is not None]
    clusters = sorted({n["cluster"] for n in nodes if n["cluster"] is not None})
    summary = {
        "clusters": clusters, "associations": len(nodes),
        "accounts": sum(1 for n in nodes if n["user"] is None), "users": sum(1 for n in nodes if n["user"] is not None),
        "roots": len(roots), "roots_per_cluster_ok": all(len(g) == 1 for g in root_groups.values()) and cycles == 0,
        "top_level_shares": group_total(top) if top else None,
        "max_global": max(below) if below else 1.0, "max_depth": max((n["depth"] for n in order), default=0),
        "null_shares": sum(1 for n in nodes if n["shares_raw"] is None),
        "parent_shares": sum(1 for n in nodes if n["parent_share"]),
        "partition_scoped": sum(1 for n in nodes if n["partition"] is not None),
        "unresolved_parents": unresolved, "duplicate_accounts": duplicate_accounts, "cycles": cycles,
        "groups_checked": groups_checked, "groups_bad": groups_bad,
        "norm_joinable": norm_joinable, "norm_agree": norm_agree, "norm_available": bool(norm_by_id),
    }
    return rows, qos_lists, summary


# --------------------------------------------------------------------------- checks

class Checks:
    def __init__(self):
        self.items: list[dict] = []

    def add(self, name: str, ok: bool | None, detail: str, fatal: bool = False):
        status = "ok" if ok else ("FAIL" if ok is False else "note")
        self.items.append({"name": name, "status": status, "detail": detail, "fatal": fatal and ok is False})
        log(f"  [{status:4}] {name}: {detail}")
        if fatal and ok is False:
            raise SystemExit(f"build refused: {name}: {detail}")


# --------------------------------------------------------------------------- feature expressions

def parse_feature_expr(expr: str | None):
    """Return ('ok', predicate) for a, a&b, a|b, [a|b] expressions, else ('skip', None)."""
    if not expr:
        return "ok", (lambda feats: True)
    e = expr.strip()
    if e.startswith("[") and e.endswith("]"):
        e = e[1:-1]
    if "&" in e and "|" in e:
        return "skip", None
    if re.search(r"[()\*#%]", e):
        return "skip", None
    if "&" in e:
        names = [n.strip() for n in e.split("&") if n.strip()]
        return "ok", (lambda feats, names=names: all(n in feats for n in names))
    if "|" in e:
        names = [n.strip() for n in e.split("|") if n.strip()]
        return "ok", (lambda feats, names=names: any(n in feats for n in names))
    name = e
    return "ok", (lambda feats, name=name: name in feats)


# --------------------------------------------------------------------------- builder

class Builder:
    def __init__(self, store_path: str, out_dir: Path, tz: str | None, title: str | None):
        self.store_path = store_path
        self.out = out_dir
        self.tz = tz
        self.title = title
        self.st = Store(store_path)
        self.checks = Checks()
        self.manifest: dict = {}
        self.sizes: dict[str, int] = {}
        self.catalog: dict[str, dict[str, dict]] = {}
        self.sources: dict[str, dict] = {}
        self.extracts: dict[str, object] = {}

    # ---- meta ---------------------------------------------------------------
    def read_meta(self):
        st = self.st
        vers = st.rows("SELECT major, minor, migration, applied_at, note FROM meta.schema_version ORDER BY major, minor")
        if not vers:
            self.checks.add("schema version", False, "meta.schema_version is empty", fatal=True)
        major = max(v["major"] for v in vers)
        minor = max(v["minor"] for v in vers if v["major"] == major)
        self.schema_version = f"{major}.{minor}"
        self.checks.add("schema version", major == SCHEMA_MAJOR,
                        f"store is {self.schema_version}; builder requires major {SCHEMA_MAJOR}", fatal=True)
        self.schema_rows = vers

        for r in st.rows("SELECT table_name, column_name, column_no, data_type, is_nullable, source_field, unit, "
                         "null_means, paired_with, enum_values, is_optional, description FROM meta.column_catalog "
                         "WHERE table_name NOT LIKE 'core.latest_%' ORDER BY table_name, column_no"):
            t = r["table_name"].removeprefix("core.")
            self.catalog.setdefault(t, {})[r["column_name"]] = r
        self.table_catalog = st.rows("SELECT table_name, is_view, grain, key_columns, parent_table, shape, source "
                                     "FROM meta.table_catalog ORDER BY table_name")

        self.files = st.rows("SELECT file_id, source, file_name, stamp, captured_at, host, cluster, slurm_version, "
                             "command, format, exit_status, warning, item_count, ingest_status, compressed_bytes, "
                             "decompressed_bytes FROM meta.source_file ORDER BY captured_at, file_id")
        self.issues = st.rows("SELECT issue_id, run_id, file_id, position, field, severity, code, detail, action "
                              "FROM meta.parse_issue ORDER BY issue_id")
        self.header_lines = st.rows("SELECT file_id, line_no, key, value FROM meta.header_line "
                                    "WHERE key IS NOT NULL ORDER BY file_id, line_no")
        self.ingest_runs = st.rows("SELECT run_id, started_at, finished_at, tool_version, subcommand, arguments, outcome "
                                   "FROM meta.ingest_run ORDER BY run_id")
        bundle = st.rows("SELECT bundle_id, name, origin, first_captured_at, last_captured_at, status FROM meta.bundle")
        self.bundle = bundle[0] if bundle else {}

        # latest usable file per source (store §7 rule), computed from meta.source_file
        for src in SOURCES:
            cands = [f for f in self.files if f["source"] == src and f["ingest_status"] in ("ok", "partial")
                     and f["exit_status"] == 0]
            cands.sort(key=lambda f: (f["captured_at"], f["file_id"]))
            allf = [f for f in self.files if f["source"] == src]
            info = {"source": src, "present": bool(cands), "files": len(allf)}
            if cands:
                f = cands[-1]
                info.update({"file_id": f["file_id"], "captured_at": f["captured_at"], "status": f["ingest_status"],
                             "item_count": f["item_count"], "slurm_version": f["slurm_version"], "warning": f["warning"],
                             "file_name": f["file_name"], "partial": f["ingest_status"] == "partial",
                             "issues": sum(1 for i in self.issues if i["file_id"] == f["file_id"])})
            elif allf:
                f = allf[-1]
                info.update({"file_id": f["file_id"], "captured_at": f["captured_at"], "status": f["ingest_status"],
                             "unusable": True, "file_name": f["file_name"],
                             "issues": sum(1 for i in self.issues if i["file_id"] == f["file_id"])})
            self.sources[src] = info
        self.absent = [s for s in SOURCES if not self.sources[s]["present"]]
        self.partial = [s for s in SOURCES if self.sources[s].get("partial")]

        cluster = st.one("SELECT cluster FROM meta.source_file WHERE cluster IS NOT NULL "
                         "GROUP BY cluster ORDER BY count(*) DESC LIMIT 1")
        self.cluster = cluster or "(unknown cluster)"
        self.slurm_version = st.one("SELECT slurm_version FROM meta.source_file WHERE slurm_version IS NOT NULL "
                                    "GROUP BY 1 ORDER BY count(*) DESC LIMIT 1")
        caps = [f["captured_at"] for f in self.files if f["captured_at"] is not None]
        self.capture_first = min(caps) if caps else None
        self.capture_last = max(caps) if caps else None
        self.capture_ref = self.sources["squeue"].get("captured_at") or self.capture_last

    def has(self, src: str) -> bool:
        return self.sources[src]["present"]

    def cap(self, src: str):
        return self.sources[src].get("captured_at")

    def cat_cols(self, table: str) -> list[str]:
        return list(self.catalog.get(table, {}).keys())

    def unlimited_pairs(self, table: str) -> dict[str, str]:
        """base column -> its _unlimited partner, from the catalog's paired_with."""
        out = {}
        for c, r in self.catalog.get(table, {}).items():
            if c.endswith("_unlimited") and r.get("paired_with"):
                out[r["paired_with"]] = c
        return out

    def fold_unlimited(self, table: str, r: dict) -> dict:
        """Drop NULLs; a NULL limit whose partner is true becomes 'inf'; partners are removed."""
        pairs = self.unlimited_pairs(table)
        partners = set(pairs.values())
        o = {}
        for k, v in r.items():
            if k in partners:
                continue
            if v is not None:
                o[k] = v
            elif k in pairs and r.get(pairs[k]):
                o[k] = "inf"
        return o

    # ---- extracts -------------------------------------------------------------
    def extract_config(self):
        rows = self.st.rows("SELECT section, key, value_printed, value_int, value_s, value_bool, value_bytes, value_at, line_no "
                            "FROM core.latest_scontrol_config ORDER BY line_no", drop_nulls=True)
        self.config_rows = rows
        self.config = {r["key"]: r for r in rows if r.get("section") == "main"}
        sched = self.config.get("SchedulerParameters", {}).get("value_printed") or ""
        sched_params = [p for p in sched.split(",") if p]
        pinned = []
        for k in PINNED_CONFIG_KEYS:
            r = self.config.get(k)
            pinned.append({"key": k, **({kk: vv for kk, vv in r.items() if kk not in ("section", "key", "line_no")} if r else {"missing": True})})
        self.weights = {f: (self.config.get(f"PriorityWeight{n}", {}).get("value_int"))
                        for f, n in [("age", "Age"), ("assoc", "Assoc"), ("fair_share", "FairShare"),
                                     ("job_size", "JobSize"), ("partition", "Partition"), ("qos", "QOS")]}
        self.extracts["config"] = {"rows": rows, "pinned": pinned, "scheduler_parameters": sched_params,
                                   "weights": self.weights, "present": self.has("scontrol-config"),
                                   "captured_at": self.cap("scontrol-config")}

    def extract_files(self):
        hdr = defaultdict(dict)
        for h in self.header_lines:
            hdr[h["file_id"]][h["key"]] = h["value"]
        files = []
        for f in self.files:
            ff = dict(f)
            ff["headers"] = {k: v for k, v in hdr.get(f["file_id"], {}).items() if k not in ("command",)}
            ff["issue_count"] = sum(1 for i in self.issues if i["file_id"] == f["file_id"])
            files.append(ff)
        by_code = Counter(i["code"] for i in self.issues)
        self.extracts["files"] = {
            "files": files, "issues": self.issues,
            "issue_codes": [{"code": c, "count": n, "text": ISSUE_CODE_TEXT.get(c, "")} for c, n in by_code.most_common()],
            "schema_version": self.schema_rows, "ingest_runs": self.ingest_runs, "bundle": self.bundle,
            "sacct_window": hdr.get(self.sources["sacct"].get("file_id"), {}).get("window") if self.has("sacct") else None,
        }

    def extract_jobs(self):
        st = self.st
        qcols = [c for c in self.cat_cols("squeue_job") if c not in ("file_id", "captured_at", "cluster", "record_no")]
        # controller fields that add to squeue's (same-meaning duplicates such as paths, printed lists and
        # identity are left to the squeue record; the UI labels every sc_ field with its source record)
        sc_fields = [
            "state", "state_flags", "reason", "state_description", "is_held", "flags", "priority", "nice",
            "start_at", "end_at", "eligible_at", "accrue_at", "deadline_at", "last_sched_eval_at", "preempt_at",
            "array_task_throttle", "array_max_tasks", "het_job_id", "het_job_offset",
            "memory_per_node_bytes", "memory_per_cpu_bytes", "cpu_count", "node_count", "task_count", "max_nodes",
            "cpus_per_task", "min_cpus_per_node", "min_tmp_disk_bytes", "time_limit_s", "time_limit_unlimited",
            "time_min_s", "features", "prefer", "restart_count", "is_requeue_allowed", "batch_host", "submit_line",
            "gres_detail", "is_dependency_any", "exit_code", "exit_signal", "derived_exit_code",
            "allocation_node_count", "allocation_cpu_count", "is_allocation_whole_node", "billable_tres",
            "tres_per_node_printed", "job_size",
        ]
        sc_fields = [f for f in sc_fields if f in self.catalog.get("scontrol_job", {})]
        sel = ", ".join(f"q.{c}" for c in qcols)
        # site-derived waiting time: capture − eligible_at (0 when eligible_at is still in the future); squeue's own
        # pending_s (PendingTime) counts from submit_at. NULL when eligible_at is NULL (held / dependency).
        # for a job that has started, the wait ended at start_at (squeue's PendingTime is start − submit then)
        sel += (", CASE WHEN q.eligible_at IS NULL THEN NULL"
                " WHEN q.state IN ('PENDING', 'RESV_DEL_HOLD') OR q.start_at IS NULL THEN greatest(0, epoch(q.captured_at) - epoch(q.eligible_at))::BIGINT"
                " ELSE greatest(0, epoch(q.start_at) - epoch(q.eligible_at))::BIGINT END AS eligible_wait_s")
        sel += ", CASE WHEN q.eligible_at > q.captured_at THEN true END AS eligible_in_future"
        sel += ", c.job_id IS NOT NULL AS sc_direct, (c.job_id IS NULL AND cc.job_id IS NOT NULL) AS sc_is_collapsed_record"
        sel += ", coalesce(c.job_id, cc.job_id) AS sc_job_id, coalesce(c.job_ref, cc.job_ref) AS sc_job_ref"
        sel += ", coalesce(c.array_task_range, cc.array_task_range) AS sc_array_task_range"
        for f in sc_fields:
            sel += f", coalesce(c.{f}, cc.{f}) AS sc_{f}"
        sql = f"""
            SELECT {sel}
            FROM core.latest_squeue_job AS q
            LEFT JOIN core.latest_scontrol_job AS c ON c.cluster = q.cluster AND c.job_ref = q.job_ref
            LEFT JOIN core.latest_scontrol_job AS cc ON cc.cluster = q.cluster AND cc.job_id = q.array_job_id
                 AND cc.array_task_range IS NOT NULL AND c.job_id IS NULL
            ORDER BY q.record_no"""
        jobs = st.rows(sql, drop_nulls=True)
        by_ref = {j["job_ref"]: j for j in jobs}
        self.jobs = jobs
        self.jobs_by_ref = by_ref

        # children of squeue rows
        for r in st.scalar_rows("SELECT job_ref, kind, tres_type, tres_name, value FROM core.latest_squeue_job_tres ORDER BY job_ref, kind, ord"):
            j = by_ref.get(r[0])
            if j is not None:
                j.setdefault("tres", []).append([r[1], r[2], r[3], r[4]])
        for r in st.scalar_rows("SELECT job_ref, partition FROM core.latest_squeue_job_partition ORDER BY job_ref, ord"):
            j = by_ref.get(r[0])
            if j is not None:
                j.setdefault("parts", []).append(r[1])
        for j in jobs:
            if "parts" not in j and j.get("partition"):
                j["parts"] = [j["partition"]]
        for r in st.scalar_rows("""
            SELECT d.job_ref, d.dep_type, d.target_job_ref, d.target_all_tasks, d.delay_s, d.dep_state,
                   t.state, t.reason
            FROM core.latest_squeue_job_dependency AS d
            LEFT JOIN core.latest_squeue_job AS t ON t.cluster = d.cluster AND t.job_ref = d.target_job_ref
            ORDER BY d.job_ref, d.ord"""):
            j = by_ref.get(r[0])
            if j is not None:
                j.setdefault("deps", []).append({"type": r[1], "target": r[2], "all_tasks": r[3], "delay_s": r[4],
                                                 "state": r[5], "target_state": r[6], "target_reason": r[7]})
        for r in st.scalar_rows("SELECT job_ref, kind, node_name FROM core.latest_squeue_job_node "
                                "WHERE kind IN ('alloc','req','sched') ORDER BY job_ref, kind, ord"):
            j = by_ref.get(r[0])
            if j is not None:
                j.setdefault("nodes_" + r[1], []).append(r[2])

        # children of the scontrol record (direct or collapsed), keyed by sc_job_id
        by_sc = defaultdict(list)
        for j in jobs:
            if "sc_job_id" in j:
                by_sc[j["sc_job_id"]].append(j)
        for r in st.scalar_rows("SELECT job_id, kind, tres_type, tres_name, value FROM core.latest_scontrol_job_tres "
                                "WHERE kind <> 'alloc' ORDER BY job_id, kind, ord"):
            for j in by_sc.get(r[0], ()):
                j.setdefault("sc_tres", []).append([r[1], r[2], r[3], r[4]])
        for r in st.scalar_rows("SELECT job_id, node_name, cpu_count, memory_allocated_bytes, cpu_used_count, memory_used_bytes "
                                "FROM core.latest_scontrol_job_allocation ORDER BY job_id, ord"):
            for j in by_sc.get(r[0], ()):
                j.setdefault("alloc", []).append([r[1], r[2], r[3], r[4], r[5]])
        for r in st.scalar_rows("SELECT job_id, partition, priority FROM core.latest_scontrol_job_priority_by_partition ORDER BY job_id, ord"):
            for j in by_sc.get(r[0], ()):
                j.setdefault("pbp", []).append([r[1], r[2]])
        self.extracts["jobs"] = jobs

    def extract_sprio(self):
        st = self.st
        rows = st.rows("""
            SELECT s.*,
                   row_number() OVER (PARTITION BY s.cluster, s.partition ORDER BY s.priority DESC, s.job_id) AS rank_in_partition,
                   count(*) OVER (PARTITION BY s.cluster, s.partition) AS eligible_in_partition,
                   s.age_weighted + s.assoc_weighted + s.fair_share_weighted + s.job_size_weighted
                     + s.partition_weighted + s.qos_weighted + coalesce(s.site_weighted, 0) - s.nice AS reconstructed,
                   s.priority - (s.age_weighted + s.assoc_weighted + s.fair_share_weighted + s.job_size_weighted
                     + s.partition_weighted + s.qos_weighted + coalesce(s.site_weighted, 0) - s.nice) AS delta,
                   q.job_ref, q.reason AS q_reason, q.pending_s AS q_pending_s, q.state AS q_state,
                   CASE WHEN q.eligible_at IS NULL THEN NULL
                        WHEN q.state IN ('PENDING', 'RESV_DEL_HOLD') OR q.start_at IS NULL THEN greatest(0, epoch(q.captured_at) - epoch(q.eligible_at))::BIGINT
                        ELSE greatest(0, epoch(q.start_at) - epoch(q.eligible_at))::BIGINT END AS q_eligible_wait_s,
                   q.assoc_id AS q_assoc_id, q.array_job_id AS q_array_job_id, q.cpu_count AS q_cpu_count,
                   q.node_count AS q_node_count, q.time_limit_s AS q_time_limit_s, q.submit_at AS q_submit_at,
                   q.eligible_at AS q_eligible_at, q.array_task_id AS q_array_task_id,
                   c.start_at AS sc_start_at, c.last_sched_eval_at AS sc_last_sched_eval_at,
                   c.array_task_range AS sc_array_task_range
            FROM core.latest_sprio_priority AS s
            LEFT JOIN (SELECT * FROM core.latest_squeue_job
                       QUALIFY row_number() OVER (PARTITION BY cluster, job_id ORDER BY array_task_id NULLS FIRST, job_ref) = 1) AS q
                   ON q.cluster = s.cluster AND q.job_id = s.job_id
            LEFT JOIN core.latest_scontrol_job AS c ON c.cluster = s.cluster AND c.job_id = s.job_id
            ORDER BY s.cluster, s.partition, rank_in_partition""", drop_nulls=True)
        for r in rows:
            for k in ("file_id", "captured_at", "cluster", "record_no"):
                r.pop(k, None)
            if "job_ref" not in r:
                r["job_ref"] = str(r["job_id"])
        self.sprio = rows
        self.extracts["sprio"] = rows

        shares = st.rows("""
            SELECT partition, count(*) AS jobs,
                   max(priority) - min(priority) AS priority_spread,
                   round((max(fair_share_weighted) - min(fair_share_weighted)) * 1.0 / nullif(max(priority) - min(priority), 0), 3) AS fair_share_share,
                   round((max(age_weighted) - min(age_weighted)) * 1.0 / nullif(max(priority) - min(priority), 0), 3) AS age_share,
                   round((max(qos_weighted) - min(qos_weighted)) * 1.0 / nullif(max(priority) - min(priority), 0), 3) AS qos_share,
                   round((max(job_size_weighted) - min(job_size_weighted)) * 1.0 / nullif(max(priority) - min(priority), 0), 3) AS job_size_share,
                   round((max(assoc_weighted) - min(assoc_weighted)) * 1.0 / nullif(max(priority) - min(priority), 0), 3) AS assoc_share,
                   round((max(coalesce(site_weighted,0)) - min(coalesce(site_weighted,0))) * 1.0 / nullif(max(priority) - min(priority), 0), 3) AS site_share,
                   round((max(nice) - min(nice)) * 1.0 / nullif(max(priority) - min(priority), 0), 3) AS nice_share
            FROM core.latest_sprio_priority
            GROUP BY partition
            ORDER BY jobs DESC""")
        # pending jobs with / without a sprio row, by reason
        with_without = st.rows("""
            SELECT q.reason, count(*) AS pending,
                   count(*) FILTER (WHERE EXISTS (SELECT 1 FROM core.latest_sprio_priority s
                                                  WHERE s.cluster = q.cluster AND s.job_id = q.job_id)) AS with_sprio
            FROM core.latest_squeue_job q WHERE q.state = 'PENDING'
            GROUP BY 1 ORDER BY pending DESC""")
        deltas = Counter(r.get("delta", 0) for r in rows)
        self.delta_hist = dict(sorted(deltas.items()))
        self.extracts["derived_rank"] = {
            "separation": shares, "with_without": with_without,
            "delta_histogram": [{"delta": k, "rows": v} for k, v in self.delta_hist.items()],
            "weights": self.weights, "present": self.has("sprio"), "captured_at": self.cap("sprio"),
            "max_partition_job_factor": st.one("SELECT max(priority_job_factor) FROM core.latest_scontrol_partition"),
            "max_qos_priority": st.one("SELECT max(priority) FROM core.latest_sacctmgr_qos"),
        }

    def extract_sshare(self):
        st = self.st
        counts = {}
        for r in st.scalar_rows("SELECT assoc_id, count(*) FILTER (WHERE state='PENDING'), count(*) FILTER (WHERE state='RUNNING') "
                                "FROM core.latest_squeue_job GROUP BY 1"):
            counts[r[0]] = (r[1], r[2])
        accts = st.rows("SELECT record_no, assoc_id, account, depth, parent_account, partition, shares_raw, shares_normalized, "
                        "usage_raw, usage_normalized, usage_effective, fair_share, level_fair_share, level_fair_share_unlimited "
                        "FROM core.latest_sshare_share WHERE user_name IS NULL ORDER BY record_no", drop_nulls=True)
        users = st.rows("SELECT record_no, assoc_id, account, user_name, partition, shares_raw, shares_normalized, "
                        "usage_raw, usage_normalized, usage_effective, fair_share, level_fair_share, level_fair_share_unlimited "
                        "FROM core.latest_sshare_share WHERE user_name IS NOT NULL ORDER BY record_no", drop_nulls=True)
        # per-account TRES (run minutes and raw usage) for cpu, mem, node, billing and gpu types
        tres = defaultdict(list)
        for r in st.scalar_rows("""
            SELECT t.record_no, t.kind, t.tres_type, t.tres_name, t.value, t.unit
            FROM core.latest_sshare_share_tres t JOIN core.latest_sshare_share s USING (file_id, record_no)
            WHERE s.user_name IS NULL AND (t.tres_type IN ('cpu','mem','node','billing') OR t.tres_name = 'gpu')
            ORDER BY t.record_no, t.kind, t.ord"""):
            tres[r[0]].append([r[1], r[2], r[3], r[4], r[5]])
        ucount = Counter(u["account"] for u in users)
        uusage = Counter(u["account"] for u in users if (u.get("usage_raw") or 0) > 0)
        for a in accts:
            a["tres"] = tres.get(a["record_no"], [])
            a["users"] = ucount.get(a["account"], 0)
            a["users_with_usage"] = uusage.get(a["account"], 0)
        # account job counts: via users' assoc ids and account name on squeue rows
        acct_jobs = {}
        for r in st.scalar_rows("SELECT account, count(*) FILTER (WHERE state='PENDING'), count(*) FILTER (WHERE state='RUNNING') "
                                "FROM core.latest_squeue_job GROUP BY 1"):
            acct_jobs[r[0]] = (r[1], r[2])
        for a in accts:
            p, rn = acct_jobs.get(a["account"], (0, 0))
            a["pending"], a["running"] = p, rn
        for u in users:
            p, rn = counts.get(u.get("assoc_id"), (0, 0))
            if p:
                u["pending"] = p
            if rn:
                u["running"] = rn
        root = next((a for a in accts if a.get("depth") == 0), None)
        total_usage = (root.get("usage_raw") if root else None) or sum(a.get("usage_raw") or 0 for a in accts if a.get("depth") == 1) or None
        self.extracts["sshare_accounts"] = {"rows": accts, "total_usage_raw_depth1": total_usage,
                                            "present": self.has("sshare"), "captured_at": self.cap("sshare")}
        self.extracts["sshare_users"] = users
        self.sshare_users = users

    def extract_assoc(self):
        st = self.st
        lim_cols = ["grp_jobs", "grp_jobs_accrue", "grp_submit_jobs", "grp_wall_s", "max_jobs", "max_jobs_accrue",
                    "max_submit_jobs", "max_wall_s"]
        pairs = self.unlimited_pairs("sacctmgr_assoc")
        lim_cols = [c for c in lim_cols if c in pairs]
        sel = ", ".join([f"{c}, {pairs[c]}" for c in lim_cols])
        rows = st.rows(f"SELECT assoc_id, account, user_name, partition, parent_account, is_default, shares_raw, "
                       f"default_qos, comment, priority, {sel} FROM core.latest_sacctmgr_assoc ORDER BY assoc_id")
        out = []
        partners = set(pairs.values())
        for r in rows:
            o = {k: v for k, v in r.items() if v is not None and k not in partners and k not in lim_cols}
            lim = {}
            for c in lim_cols:
                v, unl = r.get(c), r.get(pairs[c])
                if v is not None:
                    lim[c] = v
                elif unl:
                    lim[c] = "inf"
            if lim:
                o["lim"] = lim
            out.append(o)
        by_id = {o["assoc_id"]: o for o in out}
        for r in st.scalar_rows("SELECT assoc_id, limit_name, tres_type, tres_name, value, unit FROM core.latest_sacctmgr_assoc_tres_limit ORDER BY assoc_id, limit_name, ord"):
            a = by_id.get(r[0])
            if a is not None:
                a.setdefault("tres_limits", []).append({"limit": r[1], "tres_type": r[2], "tres_name": r[3], "value": r[4], "unit": r[5]})
        # allowed QOS lists only for associations that have a limit (the list is 15k rows in the example)
        limited = {a["assoc_id"] for a in out
                   if any(v != "inf" for v in a.get("lim", {}).values()) or "tres_limits" in a}
        if limited:
            for r in st.scalar_rows("SELECT assoc_id, qos FROM core.latest_sacctmgr_assoc_qos ORDER BY assoc_id, ord"):
                if r[0] in limited:
                    by_id[r[0]].setdefault("qos_list", []).append(r[1])
        self.extracts["assoc"] = out

    def extract_assoc_tree(self):
        """Association Shares page: the accounting tree with the site's share arithmetic (assoc_tree_rows).
        sshare's shares_normalized rides along as its own column for the cross-check; the sources are not merged."""
        st = self.st
        rows, qos_lists, summary = [], [], None
        if self.has("sacctmgr-assoc"):
            assoc = st.rows("SELECT cluster, assoc_id, item_no, account, user_name, partition, parent_account, shares_raw "
                            "FROM core.latest_sacctmgr_assoc ORDER BY item_no")
            qos_by_id: dict = {}
            for aid, q in st.scalar_rows("SELECT assoc_id, qos FROM core.latest_sacctmgr_assoc_qos ORDER BY assoc_id, ord"):
                qos_by_id.setdefault(aid, []).append(q)
            norm_by_id = {}
            if self.has("sshare"):
                norm_by_id = {r[0]: r[1] for r in st.scalar_rows(
                    "SELECT a.assoc_id, s.shares_normalized FROM core.latest_sacctmgr_assoc a "
                    "JOIN core.latest_sshare_share s ON s.cluster = a.cluster AND s.assoc_id = a.assoc_id "
                    "WHERE s.shares_normalized IS NOT NULL")}
            rows, qos_lists, summary = assoc_tree_rows(assoc, qos_by_id, norm_by_id)
        self.assoc_tree_summary = summary
        self.extracts["assoc_tree"] = {"present": self.has("sacctmgr-assoc"), "captured_at": self.cap("sacctmgr-assoc"),
                                       "sshare_present": self.has("sshare"), "qos_lists": qos_lists, "summary": summary}
        self.extracts["assoc_tree_rows"] = rows

    def extract_qos(self):
        st = self.st
        cols = [c for c in self.cat_cols("sacctmgr_qos") if c not in ("file_id", "captured_at", "cluster", "item_no")]
        rows = st.rows(f"SELECT {', '.join(cols)} FROM core.latest_sacctmgr_qos ORDER BY qos")
        out = [self.fold_unlimited("sacctmgr_qos", r) for r in rows]
        by_id = {o["qos_id"]: o for o in out}
        for r in st.scalar_rows("SELECT qos_id, qos FROM core.latest_sacctmgr_qos_preempt ORDER BY qos_id, ord"):
            if r[0] in by_id:
                by_id[r[0]].setdefault("preempt", []).append(r[1])
        for r in st.scalar_rows("SELECT qos_id, limit_name, tres_type, tres_name, value, unit FROM core.latest_sacctmgr_qos_tres_limit ORDER BY qos_id, limit_name, ord"):
            if r[0] in by_id:
                by_id[r[0]].setdefault("tres_limits", []).append({"limit": r[1], "tres_type": r[2], "tres_name": r[3], "value": r[4], "unit": r[5]})
        jc = {r[0]: (r[1], r[2]) for r in st.scalar_rows(
            "SELECT qos, count(*) FILTER (WHERE state='PENDING'), count(*) FILTER (WHERE state='RUNNING') FROM core.latest_squeue_job GROUP BY 1")}
        pq = defaultdict(list)
        for r in st.scalar_rows("SELECT qos, partition FROM core.latest_scontrol_partition WHERE qos IS NOT NULL ORDER BY partition"):
            pq[r[0]].append(r[1])
        maxp = max((o.get("priority") for o in out if isinstance(o.get("priority"), int)), default=None)
        for o in out:
            p, rn = jc.get(o.get("qos"), (0, 0))
            o["pending_jobs"], o["running_jobs"] = p, rn
            o["partitions"] = pq.get(o.get("qos"), [])
            if maxp and isinstance(o.get("priority"), int):
                o["qos_normalized"] = o["priority"] / maxp
        self.qos = out
        self.extracts["qos"] = out

    def extract_partitions(self):
        st = self.st
        cols = [c for c in self.cat_cols("scontrol_partition") if c not in ("file_id", "captured_at", "cluster", "object_no")]
        rows = st.rows(f"SELECT {', '.join(cols)} FROM core.latest_scontrol_partition ORDER BY partition")
        out = [self.fold_unlimited("scontrol_partition", r) for r in rows]
        by = {o["partition"]: o for o in out}
        for r in st.scalar_rows("SELECT partition, node_name FROM core.latest_scontrol_partition_node ORDER BY partition, ord"):
            if r[0] in by:
                by[r[0]].setdefault("nodes", []).append(r[1])
        for r in st.scalar_rows("SELECT partition, kind, name, negated FROM core.latest_scontrol_partition_access ORDER BY partition, kind, ord"):
            if r[0] in by:
                by[r[0]].setdefault("access", {}).setdefault(r[1], []).append(("-" if r[3] else "") + r[2])
        for r in st.scalar_rows("SELECT partition, kind, tres_type, tres_name, value, unit FROM core.latest_scontrol_partition_tres ORDER BY partition, kind, ord"):
            if r[0] in by:
                by[r[0]].setdefault("tres", []).append([r[1], r[2], r[3], r[4], r[5]])
        # §6.9 per-partition free resources + node state counts + GPUs by type
        for r in st.rows("""
            SELECT pn.partition, count(*) AS nodes,
                   count(*) FILTER (WHERE n.state = 'IDLE' AND n.state_flags = []) AS idle_clean,
                   sum(n.cpu_count - n.cpu_alloc_count)
                     FILTER (WHERE n.state NOT IN ('DOWN', 'UNKNOWN')
                               AND NOT list_has_any(n.state_flags, ['DRAIN', 'NOT_RESPONDING'])) AS free_cpus,
                   sum(n.cpu_count) AS cpus,
                   count(*) FILTER (WHERE n.state IN ('DOWN','UNKNOWN') OR list_has_any(n.state_flags, ['DRAIN','NOT_RESPONDING'])) AS nodes_unavailable,
                   sum(n.real_memory_bytes) AS mem_bytes,
                   sum(n.real_memory_bytes - n.alloc_memory_bytes)
                     FILTER (WHERE n.state NOT IN ('DOWN', 'UNKNOWN')
                               AND NOT list_has_any(n.state_flags, ['DRAIN', 'NOT_RESPONDING'])) AS free_mem_bytes
            FROM core.latest_scontrol_partition_node AS pn
            JOIN core.latest_scontrol_node AS n ON n.cluster = pn.cluster AND n.node_name = pn.node_name
            GROUP BY 1"""):
            if r["partition"] in by:
                by[r["partition"]]["derived"] = {k: v for k, v in r.items() if k != "partition"}
        gpu = defaultdict(dict)
        for r in st.scalar_rows("""
            SELECT pn.partition, t.tres_name, sum(t.value) AS cfg,
                   sum(a.value) AS alloc,
                   sum(t.value) FILTER (WHERE n.state NOT IN ('DOWN','UNKNOWN') AND NOT list_has_any(n.state_flags, ['DRAIN','NOT_RESPONDING'])) AS cfg_usable,
                   sum(a.value) FILTER (WHERE n.state NOT IN ('DOWN','UNKNOWN') AND NOT list_has_any(n.state_flags, ['DRAIN','NOT_RESPONDING'])) AS alloc_usable
            FROM core.latest_scontrol_partition_node pn
            JOIN core.latest_scontrol_node n ON n.cluster = pn.cluster AND n.node_name = pn.node_name
            JOIN core.latest_scontrol_node_tres t ON t.file_id = n.file_id AND t.node_name = n.node_name AND t.kind = 'cfg' AND t.tres_type = 'gres' AND t.tres_name LIKE 'gpu:%'
            LEFT JOIN core.latest_scontrol_node_tres a ON a.file_id = n.file_id AND a.node_name = n.node_name AND a.kind = 'alloc' AND a.tres_type = 'gres' AND a.tres_name = t.tres_name
            GROUP BY 1, 2 ORDER BY 1, 3 DESC"""):
            gpu[r[0]][r[1]] = {"cfg": r[2], "alloc": r[3] or 0, "cfg_usable": r[4] or 0, "alloc_usable": r[5] or 0}
        for p, g in gpu.items():
            if p in by:
                by[p]["gpus"] = g
        # job counts per listed partition
        for r in st.scalar_rows("""
            SELECT pp.partition, count(*) FILTER (WHERE j.state='PENDING'), count(*) FILTER (WHERE j.state='RUNNING')
            FROM core.latest_squeue_job j JOIN core.latest_squeue_job_partition pp USING (file_id, job_ref)
            GROUP BY 1"""):
            if r[0] in by:
                by[r[0]]["pending_jobs"], by[r[0]]["running_jobs"] = r[1], r[2]
        self.partitions = out
        self.extracts["partitions"] = out

        # partition queue detail (aggregates so the Partitions page does not load jobs.js)
        detail = defaultdict(lambda: {"by_reason": {}, "running_by_user": {}, "pending_by_user": {}, "running_cpus_by_user": {}})
        for r in st.scalar_rows("""
            SELECT pp.partition, coalesce(j.reason, 'None'), count(*)
            FROM core.latest_squeue_job j JOIN core.latest_squeue_job_partition pp USING (file_id, job_ref)
            WHERE j.state = 'PENDING' GROUP BY 1, 2"""):
            detail[r[0]]["by_reason"][r[1]] = r[2]
        for r in st.scalar_rows("""
            SELECT pp.partition, j.user_name, count(*) FILTER (WHERE j.state='RUNNING'), count(*) FILTER (WHERE j.state='PENDING'),
                   sum(j.cpu_count) FILTER (WHERE j.state='RUNNING')
            FROM core.latest_squeue_job j JOIN core.latest_squeue_job_partition pp USING (file_id, job_ref)
            WHERE j.state IN ('RUNNING','PENDING') GROUP BY 1, 2"""):
            d = detail[r[0]]
            if r[2]:
                d["running_by_user"][r[1]] = r[2]
                d["running_cpus_by_user"][r[1]] = r[4]
            if r[3]:
                d["pending_by_user"][r[1]] = r[3]
        self.extracts["derived_partition_queue"] = dict(detail)
        # user × listed partition × job QOS × state aggregates (Fair Share page: user filters and per-user y measures).
        # f = full job values (use when filtering to one listed partition); w = values divided by the number of
        # partitions the job lists (use when summing over all partitions, so a multi-partition job counts once).
        # vector order: jobs, cpus, mem_bytes (MinMemory × nodes), gpus (gres/gpu), nodes, time_limit_s (unlimited → 0),
        # cpu_hours (cpus × limit h), cpu_gib_hours (cpus × limit h × GiB), pending_s, unlimited_count
        self.extracts["derived_user_jobs"] = [
            {"u": r[0], "p": r[1], "q": r[2], "s": r[3], "f": [jsonable(x) for x in r[4:14]], "w": [jsonable(x) for x in r[14:24]]}
            for r in st.scalar_rows("""
            WITH g AS (
                SELECT file_id, job_ref, sum(value) AS gpus FROM core.latest_squeue_job_tres
                WHERE kind = 'alloc' AND tres_type = 'gres' AND tres_name = 'gpu' GROUP BY ALL
            ), j AS (
                SELECT j.user_name, pp.partition, j.qos, j.state,
                       count(*) OVER (PARTITION BY j.file_id, j.job_ref) AS np,
                       coalesce(j.cpu_count, 0) AS cpu, coalesce(j.min_memory_bytes, 0) * coalesce(j.node_count, 1) AS mem,
                       coalesce(g.gpus, 0) AS gpu, coalesce(j.node_count, 0) AS nodes,
                       CASE WHEN j.time_limit_unlimited THEN 0 ELSE coalesce(j.time_limit_s, 0) END AS tl,
                       CASE WHEN j.time_limit_unlimited THEN 1 ELSE 0 END AS unl, coalesce(j.pending_s, 0) AS pend
                FROM core.latest_squeue_job j
                JOIN core.latest_squeue_job_partition pp USING (file_id, job_ref)
                LEFT JOIN g USING (file_id, job_ref)
                WHERE j.state IN ('PENDING', 'RUNNING')
            )
            SELECT user_name, partition, qos, state,
                   count(*), sum(cpu), sum(mem), sum(gpu), sum(nodes), sum(tl), sum(cpu * tl / 3600.0),
                   sum(cpu * tl / 3600.0 * mem / 1073741824.0), sum(CASE WHEN state = 'PENDING' THEN pend ELSE 0 END), sum(unl),
                   sum(1.0 / np), sum(cpu / np), sum(mem / np), sum(gpu / np), sum(nodes / np), sum(tl / np), sum(cpu * tl / 3600.0 / np),
                   sum(cpu * tl / 3600.0 * mem / 1073741824.0 / np), sum(CASE WHEN state = 'PENDING' THEN pend ELSE 0 END / np), sum(unl / np)
            FROM j GROUP BY ALL ORDER BY 1, 2, 3, 4""")]

    def extract_nodes(self):
        st = self.st
        cols = [c for c in self.cat_cols("scontrol_node") if c not in ("file_id", "captured_at", "cluster", "object_no")]
        rows = st.rows(f"SELECT {', '.join(cols)} FROM core.latest_scontrol_node ORDER BY node_name", drop_nulls=True)
        by = {o["node_name"]: o for o in rows}
        for r in st.scalar_rows("SELECT node_name, kind, tres_type, tres_name, value FROM core.latest_scontrol_node_tres ORDER BY node_name, kind, ord"):
            if r[0] in by:
                by[r[0]].setdefault("tres", []).append([r[1], r[2], r[3], r[4]])
        for r in st.scalar_rows("SELECT node_name, kind, tres_type, tres_name, value FROM core.latest_scontrol_node_gres ORDER BY node_name, kind, ord"):
            if r[0] in by:
                by[r[0]].setdefault("gres", []).append([r[1], r[2], r[3], r[4]])
        for r in st.scalar_rows("SELECT node_name, kind, feature FROM core.latest_scontrol_node_feature ORDER BY node_name, kind, ord"):
            if r[0] in by:
                by[r[0]].setdefault("features_" + r[1], []).append(r[2])
        for r in st.scalar_rows("SELECT node_name, partition FROM core.latest_scontrol_node_partition ORDER BY node_name, ord"):
            if r[0] in by:
                by[r[0]].setdefault("partitions", []).append(r[1])
        for o in rows:
            if "partitions" not in o and o.get("partition"):
                o["partitions"] = [o["partition"]]
        # jobs on the node (squeue alloc list, with the controller's per-node allocation when present)
        alloc = {}
        for r in st.scalar_rows("SELECT c.job_ref, a.node_name, a.cpu_count, a.memory_allocated_bytes FROM core.latest_scontrol_job_allocation a "
                                "JOIN core.latest_scontrol_job c USING (file_id, job_id)"):
            alloc[(r[0], r[1])] = (r[2], r[3])
        for r in st.scalar_rows("SELECT n.node_name, j.job_ref, j.user_name, j.account, j.state FROM core.latest_squeue_job_node n "
                                "JOIN core.latest_squeue_job j USING (file_id, job_ref) WHERE n.kind = 'alloc' ORDER BY n.node_name, j.job_ref"):
            if r[0] in by:
                a = alloc.get((r[1], r[0]), (None, None))
                by[r[0]].setdefault("jobs", []).append([r[1], r[2], r[3], r[4], a[0], a[1]])
        self.nodes = rows
        self.extracts["nodes"] = rows

    def extract_reservations(self):
        st = self.st
        cols = [c for c in self.cat_cols("scontrol_reservation") if c not in ("file_id", "captured_at", "cluster", "object_no")]
        rows = st.rows(f"SELECT {', '.join(cols)} FROM core.latest_scontrol_reservation ORDER BY start_at, reservation", drop_nulls=True)
        by = {o["reservation"]: o for o in rows}
        for r in st.scalar_rows("SELECT reservation, node_name FROM core.latest_scontrol_reservation_node ORDER BY reservation, ord"):
            if r[0] in by:
                by[r[0]].setdefault("nodes", []).append(r[1])
        for r in st.scalar_rows("SELECT reservation, kind, name, negated FROM core.latest_scontrol_reservation_access ORDER BY reservation, kind, ord"):
            if r[0] in by:
                by[r[0]].setdefault("access", {}).setdefault(r[1], []).append(("-" if r[3] else "") + r[2])
        for r in st.scalar_rows("SELECT reservation, tres_type, tres_name, value, unit FROM core.latest_scontrol_reservation_tres ORDER BY reservation, ord"):
            if r[0] in by:
                by[r[0]].setdefault("tres", []).append([r[1], r[2], r[3], r[4]])
        # partitions touched by the reservation's nodes
        np_ = defaultdict(set)
        for n in self.nodes:
            for p in n.get("partitions", []):
                np_[n["node_name"]].add(p)
        for o in rows:
            ps = Counter()
            for n in o.get("nodes", []):
                for p in np_.get(n, ()):
                    ps[p] += 1
            o["partitions_touched"] = dict(ps)
        self.extracts["reservations"] = rows

    def extract_sacct(self):
        st = self.st
        rows = st.rows("""
            SELECT j.file_id, j.job_ref, j.job_id, j.array_job_id, j.array_task_id, j.het_job_id, j.job_name, j.user_name, j.account,
                   j.assoc_id, j.partition, j.partition_printed, j.qos, j.state, j.cancelled_by_uid, j.submit_at, j.eligible_at,
                   j.start_at, j.end_at, j.elapsed_s, j.suspended_s, j.time_limit_s, j.time_limit_unlimited, j.cpu_time_s,
                   j.total_cpu_s, j.exit_code, j.exit_signal, j.derived_exit_code, j.derived_exit_signal, j.alloc_cpu_count,
                   j.req_cpu_count, j.alloc_node_count, j.req_node_count, j.node_count, j.nodes_printed, j.reservation,
                   j.reason, j.flags, j.priority, j.restart_count, j.planned_s, j.planned_cpu_s, j.min_memory_bytes,
                   j.consumed_energy_joules, j.features, j.exclusive,
                   CASE WHEN j.start_at IS NOT NULL AND j.eligible_at IS NOT NULL AND j.start_at >= j.eligible_at
                        THEN epoch(j.start_at) - epoch(j.eligible_at) END AS wait_s
            FROM core.sacct_job_dedup AS j
            ORDER BY j.submit_at, j.job_ref""", drop_nulls=True)
        key = {}
        for r in rows:
            key[(r["file_id"], r["job_ref"])] = r
        for r in st.scalar_rows("SELECT file_id, job_ref, kind, tres_type, tres_name, value FROM core.sacct_job_tres "
                                "WHERE kind IN ('req','alloc') AND (tres_type IN ('cpu','mem','node','billing') OR tres_type = 'gres') "
                                "ORDER BY file_id, job_ref, kind, ord"):
            j = key.get((r[0], r[1]))
            if j is not None:
                j.setdefault("tres", []).append([r[2], r[3], r[4], r[5]])
        in_squeue = set(self.jobs_by_ref.keys())
        for r in rows:
            r.pop("file_id", None)
            if r["job_ref"] in in_squeue:
                r["in_squeue"] = True
        self.sacct_jobs = rows
        self.extracts["sacct_jobs"] = rows
        steps = st.rows("""
            SELECT s.job_ref, count(*) AS steps, max(s.max_rss_bytes) AS max_rss_bytes, sum(s.total_cpu_s) AS total_cpu_s,
                   max(s.max_vmem_bytes) AS max_vmem_bytes, max(s.exit_code) AS worst_exit_code, max(s.exit_signal) AS worst_exit_signal,
                   sum(s.elapsed_s) AS elapsed_sum_s, max(s.alloc_cpu_count) AS alloc_cpu_count,
                   string_agg(s.step_name || ':' || coalesce(s.state, '?'), ',' ORDER BY s.record_no) AS step_states
            FROM core.sacct_step_dedup AS s
            GROUP BY s.job_ref ORDER BY s.job_ref""", drop_nulls=True)
        self.extracts["sacct_steps_summary"] = steps
        self.sacct_step_count = st.one("SELECT count(*) FROM core.sacct_step_dedup") or 0

    def extract_derived(self):
        st = self.st
        # §6.4 usage against MaxTRESPerUser
        usage_vs_limits = st.rows("""
            WITH qflags AS (
                SELECT qos, list_contains(flags, 'OVERRIDE_PARTITION_QOS') AS override
                FROM core.latest_sacctmgr_qos
            ), jp AS (
                SELECT j.file_id, j.job_ref, j.user_name, j.state, j.reason, j.qos AS job_qos,
                       pp.partition, pt.qos AS part_qos,
                       CASE WHEN qf.override THEN j.qos ELSE coalesce(pt.qos, j.qos) END AS eff_qos
                FROM core.latest_squeue_job AS j
                JOIN core.latest_squeue_job_partition AS pp USING (file_id, job_ref)
                LEFT JOIN core.latest_scontrol_partition AS pt ON pt.partition = pp.partition
                LEFT JOIN qflags AS qf ON qf.qos = j.qos
            ), req AS (
                SELECT file_id, job_ref, tres_type, tres_name, sum(value) AS v
                FROM core.latest_squeue_job_tres WHERE kind = 'alloc'
                GROUP BY ALL
            ), usage AS (
                SELECT user_name, eff AS qos, tres_type, tres_name, sum(v) AS used, count(DISTINCT job_ref) AS jobs
                FROM (SELECT DISTINCT jp.file_id, jp.job_ref, jp.user_name,
                             unnest([jp.job_qos, jp.part_qos]) AS eff
                      FROM jp WHERE jp.state = 'RUNNING') AS s
                JOIN req USING (file_id, job_ref)
                WHERE eff IS NOT NULL
                GROUP BY ALL
            ), lim AS (
                SELECT q.qos, l.tres_type, l.tres_name, l.value AS lim, l.unit
                FROM core.latest_sacctmgr_qos AS q
                JOIN core.latest_sacctmgr_qos_tres_limit AS l USING (file_id, qos_id)
                WHERE l.limit_name = 'MaxTRESPerUser'
            )
            SELECT u.user_name, u.qos, u.tres_type, u.tres_name, u.used, u.jobs, l.lim, l.unit,
                   round(u.used / l.lim, 3) AS fraction
            FROM usage AS u
            -- §6.4 writes USING (qos, tres_type, tres_name); tres_name is NULL for cpu and mem, and USING never
            -- matches NULL, so the join is written NULL-safe here (flagged in the build report)
            JOIN lim AS l ON l.qos = u.qos AND l.tres_type = u.tres_type AND l.tres_name IS NOT DISTINCT FROM u.tres_name
            ORDER BY fraction DESC, u.user_name""")
        # the same usage without the limit join (Inspector: usage in any QOS scope the job touches)
        usage_all = st.rows("""
            WITH qflags AS (
                SELECT qos, list_contains(flags, 'OVERRIDE_PARTITION_QOS') AS override FROM core.latest_sacctmgr_qos
            ), jp AS (
                SELECT j.file_id, j.job_ref, j.user_name, j.state, j.qos AS job_qos, pt.qos AS part_qos
                FROM core.latest_squeue_job AS j
                JOIN core.latest_squeue_job_partition AS pp USING (file_id, job_ref)
                LEFT JOIN core.latest_scontrol_partition AS pt ON pt.partition = pp.partition
            ), req AS (
                SELECT file_id, job_ref, tres_type, tres_name, sum(value) AS v
                FROM core.latest_squeue_job_tres WHERE kind = 'alloc' GROUP BY ALL
            )
            SELECT user_name, eff AS qos, tres_type, tres_name, sum(v) AS used, count(DISTINCT job_ref) AS jobs
            FROM (SELECT DISTINCT jp.file_id, jp.job_ref, jp.user_name, unnest([jp.job_qos, jp.part_qos]) AS eff
                  FROM jp WHERE jp.state = 'RUNNING') AS s
            JOIN req USING (file_id, job_ref)
            WHERE eff IS NOT NULL AND (tres_type IN ('cpu','mem','node') OR tres_type = 'gres')
            GROUP BY ALL ORDER BY qos, user_name""")
        # running usage per QOS scope (all users), for GrpTRES
        qos_usage = st.rows("""
            WITH jp AS (
                SELECT j.file_id, j.job_ref, j.qos AS job_qos, pt.qos AS part_qos
                FROM core.latest_squeue_job AS j
                JOIN core.latest_squeue_job_partition AS pp USING (file_id, job_ref)
                LEFT JOIN core.latest_scontrol_partition AS pt ON pt.partition = pp.partition
                WHERE j.state = 'RUNNING'
            ), req AS (
                SELECT file_id, job_ref, tres_type, tres_name, sum(value) AS v
                FROM core.latest_squeue_job_tres WHERE kind = 'alloc' GROUP BY ALL
            )
            SELECT eff AS qos, tres_type, tres_name, sum(v) AS used, count(DISTINCT job_ref) AS jobs
            FROM (SELECT DISTINCT jp.file_id, jp.job_ref, unnest([jp.job_qos, jp.part_qos]) AS eff FROM jp) AS s
            JOIN req USING (file_id, job_ref)
            WHERE eff IS NOT NULL AND (tres_type IN ('cpu','mem','node') OR tres_type = 'gres')
            GROUP BY ALL ORDER BY qos""")
        # jobs per user and QOS scope (running / pending), for max_jobs_per_user
        user_qos_jobs = st.rows("""
            WITH jp AS (
                SELECT DISTINCT j.file_id, j.job_ref, j.user_name, j.state, unnest([j.qos, pt.qos]) AS eff
                FROM core.latest_squeue_job AS j
                JOIN core.latest_squeue_job_partition AS pp USING (file_id, job_ref)
                LEFT JOIN core.latest_scontrol_partition AS pt ON pt.partition = pp.partition
            )
            SELECT user_name, eff AS qos, count(*) FILTER (WHERE state='RUNNING') AS running,
                   count(*) FILTER (WHERE state='PENDING') AS pending
            FROM jp WHERE eff IS NOT NULL GROUP BY ALL""")
        # match-rate statement for the method note: usage + request > limit among QOSMax* pending jobs
        match = st.rows("""
            WITH qflags AS (
                SELECT qos, list_contains(flags, 'OVERRIDE_PARTITION_QOS') AS override FROM core.latest_sacctmgr_qos
            ), jp AS (
                SELECT j.file_id, j.job_ref, j.user_name, j.state, j.reason, j.qos AS job_qos, pp.partition, pt.qos AS part_qos,
                       CASE WHEN qf.override THEN j.qos ELSE coalesce(pt.qos, j.qos) END AS eff_qos
                FROM core.latest_squeue_job AS j
                JOIN core.latest_squeue_job_partition AS pp USING (file_id, job_ref)
                LEFT JOIN core.latest_scontrol_partition AS pt ON pt.partition = pp.partition
                LEFT JOIN qflags AS qf ON qf.qos = j.qos
            ), req AS (
                SELECT file_id, job_ref, tres_type, tres_name, sum(value) AS v
                FROM core.latest_squeue_job_tres WHERE kind = 'alloc' GROUP BY ALL
            ), usage AS (
                SELECT user_name, eff AS qos, tres_type, tres_name, sum(v) AS used
                FROM (SELECT DISTINCT jp.file_id, jp.job_ref, jp.user_name, unnest([jp.job_qos, jp.part_qos]) AS eff
                      FROM jp WHERE jp.state = 'RUNNING') AS s
                JOIN req USING (file_id, job_ref) WHERE eff IS NOT NULL GROUP BY ALL
            ), lim AS (
                SELECT q.qos, l.tres_type, l.tres_name, l.value AS lim
                FROM core.latest_sacctmgr_qos AS q JOIN core.latest_sacctmgr_qos_tres_limit AS l USING (file_id, qos_id)
                WHERE l.limit_name = 'MaxTRESPerUser'
            ), pend AS (
                SELECT jp.job_ref, jp.user_name, jp.reason, jp.eff_qos,
                       CASE jp.reason WHEN 'QOSMaxCpuPerUserLimit' THEN 'cpu' WHEN 'QOSMaxMemoryPerUser' THEN 'mem' ELSE 'gres' END AS tt
                FROM jp WHERE jp.state = 'PENDING' AND jp.reason IN ('QOSMaxCpuPerUserLimit','QOSMaxMemoryPerUser','QOSMaxGRESPerUser')
            )
            SELECT p.reason, count(DISTINCT p.job_ref) AS jobs,
                   count(DISTINCT p.job_ref) FILTER (WHERE coalesce(u.used, 0) + r.v > l.lim) AS over
            FROM pend p
            JOIN req r ON r.job_ref = p.job_ref AND r.tres_type = p.tt
            JOIN lim l ON l.qos = p.eff_qos AND l.tres_type = r.tres_type AND l.tres_name IS NOT DISTINCT FROM r.tres_name
            LEFT JOIN usage u ON u.user_name = p.user_name AND u.qos = p.eff_qos AND u.tres_type = r.tres_type AND u.tres_name IS NOT DISTINCT FROM r.tres_name
            GROUP BY 1 ORDER BY 1""")
        # §6.5 associations with a job limit and the user's counts
        assoc_limits = st.rows("""
            SELECT a.assoc_id, a.user_name, a.account, a.partition, a.max_jobs, a.max_jobs_unlimited, a.grp_jobs, a.grp_jobs_unlimited,
                   a.max_submit_jobs, a.max_submit_jobs_unlimited, a.max_wall_s, a.max_wall_unlimited,
                   count(j.job_ref) FILTER (WHERE j.state = 'RUNNING') AS running,
                   count(j.job_ref) FILTER (WHERE j.state = 'PENDING') AS pending
            FROM core.latest_sacctmgr_assoc AS a
            LEFT JOIN core.latest_squeue_job AS j ON j.cluster = a.cluster AND j.assoc_id = a.assoc_id
            WHERE NOT a.max_jobs_unlimited OR NOT a.grp_jobs_unlimited OR NOT a.max_submit_jobs_unlimited OR NOT a.max_wall_unlimited
            GROUP BY ALL ORDER BY running DESC""", drop_nulls=True)
        # running / pending / submitted counts per association (Inspector: association vs counts)
        assoc_counts = {r[0]: {"running": r[1], "pending": r[2], "submitted": r[3]} for r in st.scalar_rows(
            "SELECT assoc_id, count(*) FILTER (WHERE state='RUNNING'), count(*) FILTER (WHERE state='PENDING'), count(*) "
            "FROM core.latest_squeue_job GROUP BY 1")}
        # account-level counts (all users under the account)
        acct_counts = {r[0]: {"running": r[1], "pending": r[2]} for r in st.scalar_rows(
            "SELECT account, count(*) FILTER (WHERE state='RUNNING'), count(*) FILTER (WHERE state='PENDING') FROM core.latest_squeue_job GROUP BY 1")}
        self.extracts["derived_usage_vs_limits"] = {
            "usage_vs_limits": usage_vs_limits, "usage_all": usage_all, "qos_usage": qos_usage,
            "user_qos_jobs": user_qos_jobs, "match_rates": match, "assoc_limits": assoc_limits,
            "assoc_counts": assoc_counts, "account_counts": acct_counts,
        }
        # §6.5 array throttles
        arrays = st.rows("""
            SELECT c.cluster, c.job_id AS array_job_id, c.array_task_range, c.array_task_throttle, c.array_max_tasks,
                   count(*) FILTER (WHERE q.state = 'RUNNING') AS running_tasks,
                   count(*) FILTER (WHERE q.state = 'PENDING') AS pending_tasks,
                   count(*) AS tasks_in_squeue
            FROM core.latest_scontrol_job AS c
            JOIN core.latest_squeue_job AS q ON q.cluster = c.cluster AND q.array_job_id = c.job_id
            WHERE c.array_task_range IS NOT NULL
            GROUP BY ALL ORDER BY pending_tasks DESC""", drop_nulls=True)
        # arrays without a collapsed record (all tasks split): counts by array_job_id
        arrays_all = st.rows("""
            SELECT q.array_job_id, count(*) FILTER (WHERE q.state='RUNNING') AS running_tasks,
                   count(*) FILTER (WHERE q.state='PENDING') AS pending_tasks, count(*) AS tasks_in_squeue
            FROM core.latest_squeue_job q WHERE q.array_job_id IS NOT NULL GROUP BY 1""", drop_nulls=True)
        self.extracts["derived_array"] = {"throttled": arrays, "all": arrays_all}

        # §6.7 capacity classes
        classes = st.rows("""
            SELECT CASE WHEN state IN ('DOWN', 'UNKNOWN')
                          OR list_has_any(state_flags, ['DRAIN', 'NOT_RESPONDING']) THEN 'unavailable'
                        ELSE 'usable' END AS class,
                   count(*) AS nodes, sum(cpu_count) AS cpus, sum(cpu_alloc_count) AS cpus_allocated,
                   sum(real_memory_bytes) AS mem_bytes, sum(alloc_memory_bytes) AS mem_allocated_bytes,
                   count(*) FILTER (WHERE list_has_any(state_flags, ['RESERVED','PLANNED'])) AS nodes_planned_or_reserved,
                   sum(cpu_count - cpu_alloc_count) FILTER (WHERE list_has_any(state_flags, ['RESERVED','PLANNED'])) AS cpus_free_planned_or_reserved,
                   sum(real_memory_bytes - alloc_memory_bytes) FILTER (WHERE list_has_any(state_flags, ['RESERVED','PLANNED'])) AS mem_free_planned_or_reserved
            FROM core.latest_scontrol_node
            GROUP BY 1""")
        gpu_classes = st.rows("""
            SELECT CASE WHEN n.state IN ('DOWN', 'UNKNOWN') OR list_has_any(n.state_flags, ['DRAIN', 'NOT_RESPONDING']) THEN 'unavailable' ELSE 'usable' END AS class,
                   t.tres_name,
                   sum(t.value) AS cfg,
                   sum(a.value) AS alloc,
                   sum(t.value - coalesce(a.value, 0)) FILTER (WHERE list_has_any(n.state_flags, ['RESERVED','PLANNED'])) AS free_planned_or_reserved
            FROM core.latest_scontrol_node n
            JOIN core.latest_scontrol_node_tres t ON t.file_id = n.file_id AND t.node_name = n.node_name AND t.kind = 'cfg' AND t.tres_type = 'gres'
            LEFT JOIN core.latest_scontrol_node_tres a ON a.file_id = n.file_id AND a.node_name = n.node_name AND a.kind = 'alloc' AND a.tres_type = 'gres' AND a.tres_name = t.tres_name
            GROUP BY 1, 2 ORDER BY 2, 1""")
        # §6.8 GPU supply vs pending demand by type
        gpu_demand = st.rows("""
            WITH cfg AS (
                SELECT tres_name, sum(value) AS configured FROM core.latest_scontrol_node_tres
                WHERE kind = 'cfg' AND tres_type = 'gres' AND tres_name LIKE 'gpu:%' GROUP BY 1
            ), alloc AS (
                SELECT tres_name, sum(value) AS allocated FROM core.latest_scontrol_node_tres
                WHERE kind = 'alloc' AND tres_type = 'gres' AND tres_name LIKE 'gpu:%' GROUP BY 1
            ), demand AS (
                SELECT t.tres_name,
                       sum(CASE t.kind WHEN 'per_node' THEN t.value * coalesce(c.node_count, 1)
                                       WHEN 'per_task' THEN t.value * coalesce(c.task_count, 1)
                                       ELSE t.value END) AS pending_gpus,
                       count(DISTINCT c.job_id) AS pending_jobs
                FROM core.latest_scontrol_job AS c
                JOIN core.latest_scontrol_job_tres AS t USING (file_id, job_id)
                WHERE c.state = 'PENDING' AND t.tres_type = 'gres' AND t.kind IN ('per_job', 'per_node', 'per_task')
                GROUP BY 1
            )
            SELECT coalesce(cfg.tres_name, demand.tres_name) AS gpu_type,
                   cfg.configured, alloc.allocated, cfg.configured - coalesce(alloc.allocated, 0) AS free,
                   demand.pending_gpus, demand.pending_jobs
            FROM cfg FULL JOIN alloc USING (tres_name) FULL JOIN demand USING (tres_name)
            ORDER BY configured DESC NULLS LAST""")
        self.extracts["derived_capacity"] = {"classes": classes, "gpu_classes": gpu_classes, "gpu_demand": gpu_demand,
                                             "captured_at": self.cap("scontrol-node"), "present": self.has("scontrol-node")}

        # queue summary for the Overview / History pages
        by_state = st.rows("SELECT state, count(*) AS jobs, sum(cpu_count) AS cpus FROM core.latest_squeue_job GROUP BY 1 ORDER BY 2 DESC")
        by_reason = st.rows("SELECT coalesce(reason, 'None') AS reason, count(*) AS jobs FROM core.latest_squeue_job WHERE state='PENDING' GROUP BY 1 ORDER BY 2 DESC")
        gpu_alloc = st.one("SELECT sum(value) FROM core.latest_squeue_job_tres t JOIN core.latest_squeue_job j USING (file_id, job_ref) "
                           "WHERE j.state='RUNNING' AND t.kind='alloc' AND t.tres_type='gres' AND t.tres_name='gpu'")
        summary = {
            "by_state": by_state, "by_reason": by_reason,
            "pending": sum(r["jobs"] for r in by_state if r["state"] == "PENDING"),
            "running": sum(r["jobs"] for r in by_state if r["state"] == "RUNNING"),
            "users_pending": st.one("SELECT count(DISTINCT user_name) FROM core.latest_squeue_job WHERE state='PENDING'") or 0,
            "users_running": st.one("SELECT count(DISTINCT user_name) FROM core.latest_squeue_job WHERE state='RUNNING'") or 0,
            "oldest_pending_s": st.one("SELECT max(pending_s) FROM core.latest_squeue_job WHERE state='PENDING'"),
            "oldest_pending_job": st.one("SELECT job_ref FROM core.latest_squeue_job WHERE state='PENDING' ORDER BY pending_s DESC NULLS LAST LIMIT 1"),
            "oldest_eligible_wait_s": st.one("SELECT max(epoch(captured_at) - epoch(eligible_at)) FROM core.latest_squeue_job WHERE state='PENDING' AND eligible_at IS NOT NULL"),
            "oldest_eligible_job": st.one("SELECT job_ref FROM core.latest_squeue_job WHERE state='PENDING' AND eligible_at IS NOT NULL ORDER BY eligible_at LIMIT 1"),
            "pending_without_eligible": st.one("SELECT count(*) FROM core.latest_squeue_job WHERE state='PENDING' AND eligible_at IS NULL") or 0,
            "running_cpus": st.one("SELECT sum(cpu_count) FROM core.latest_squeue_job WHERE state='RUNNING'") or 0,
            "running_gpus": gpu_alloc or 0,
            "pending_cpus": st.one("SELECT sum(cpu_count) FROM core.latest_squeue_job WHERE state='PENDING'") or 0,
            "multi_partition_jobs": st.one("SELECT count(*) FROM core.latest_squeue_job WHERE partition IS NULL AND partition_printed IS NOT NULL") or 0,
            "jobs": len(self.jobs), "present": self.has("squeue"), "captured_at": self.cap("squeue"),
            "pending_by_partition": st.rows("""
                SELECT pp.partition, count(*) FILTER (WHERE j.state='PENDING') AS pending, count(*) FILTER (WHERE j.state='RUNNING') AS running
                FROM core.latest_squeue_job j JOIN core.latest_squeue_job_partition pp USING (file_id, job_ref) GROUP BY 1 ORDER BY pending DESC"""),
        }
        self.extracts["derived_queue_summary"] = summary
        self.queue_summary = summary

    def extract_fit_groups(self):
        """§6.6 run per idle-node shape group: idle nodes (IDLE, no flags) grouped by partition set, CPU/memory/GPU shape
        and active features; for each group the pending jobs (scontrol records) in those partitions that fit the configured shape."""
        st = self.st
        groups: dict[tuple, dict] = {}
        for n in self.nodes:
            if n.get("state") != "IDLE" or n.get("state_flags"):
                continue
            gpus = tuple(sorted((t[2], t[3]) for t in n.get("tres", []) if t[0] == "cfg" and t[1] == "gres" and t[2] and t[2].startswith("gpu:")))
            key = (tuple(sorted(n.get("partitions", []))), n.get("cpu_effective_count"), n.get("real_memory_bytes"), gpus,
                   tuple(sorted(n.get("features_active", []))))
            g = groups.setdefault(key, {"partitions": list(key[0]), "cpus": key[1], "mem_bytes": key[2],
                                        "gpus": [list(x) for x in gpus], "features": list(key[4]), "nodes": []})
            g["nodes"].append(n["node_name"])
        pend = st.rows("""
            SELECT c.job_id, c.cpu_count, c.node_count, c.task_count, c.features,
                   coalesce(c.memory_per_node_bytes, c.memory_per_cpu_bytes * c.cpu_count / greatest(c.node_count, 1)) AS mem_per_node_needed,
                   list(DISTINCT jp.partition) AS parts,
                   (SELECT mode(q.reason) FROM core.latest_squeue_job q WHERE q.cluster = c.cluster AND (q.job_ref = c.job_ref OR (c.array_task_range IS NOT NULL AND q.array_job_id = c.job_id)) AND q.state = 'PENDING') AS reason,
                   (SELECT count(*) FROM core.latest_squeue_job q WHERE q.cluster = c.cluster AND (q.job_ref = c.job_ref OR (c.array_task_range IS NOT NULL AND q.array_job_id = c.job_id)) AND q.state = 'PENDING') AS tasks
            FROM core.latest_scontrol_job c
            LEFT JOIN core.latest_scontrol_job_partition jp USING (file_id, job_id)
            WHERE c.state = 'PENDING'
            GROUP BY ALL""")
        gpu_req = defaultdict(dict)
        for r in st.scalar_rows("""
            SELECT t.job_id, t.tres_name, sum(t.value) FROM core.latest_scontrol_job_tres t
            JOIN core.latest_scontrol_job c USING (file_id, job_id)
            WHERE c.state = 'PENDING' AND t.tres_type = 'gres' AND t.kind IN ('per_node', 'per_job') GROUP BY ALL"""):
            gpu_req[r[0]][r[1]] = r[2]
        out = []
        for key, g in groups.items():
            pset = set(g["partitions"])
            gcfg = dict((name, val) for name, val in g["gpus"])
            gcfg_total = sum(gcfg.values())
            feats = set(g["features"])
            fit_jobs, fit_tasks, reasons, unevaluated = 0, 0, Counter(), 0
            for p in pend:
                if not p["parts"] or not (pset & set(p["parts"])):
                    continue
                if (p["cpu_count"] or 0) > (g["cpus"] or 0):
                    continue
                if (p["mem_per_node_needed"] or 0) > (g["mem_bytes"] or 0):
                    continue
                ok = True
                for name, val in gpu_req.get(p["job_id"], {}).items():
                    have = gcfg_total if name == "gpu" else gcfg.get(name, 0)
                    if have < val:
                        ok = False
                        break
                if not ok:
                    continue
                status, pred = parse_feature_expr(p["features"])
                if status == "skip":
                    unevaluated += 1
                elif not pred(feats):
                    continue
                fit_jobs += 1
                fit_tasks += p["tasks"] or 0
                reasons[p["reason"] or "None"] += p["tasks"] or 1
            g["node_count"] = len(g["nodes"])
            g["fit_jobs"] = fit_jobs
            g["fit_tasks"] = fit_tasks
            g["features_unevaluated"] = unevaluated
            g["top_reasons"] = [{"reason": r, "tasks": n} for r, n in reasons.most_common(5)]
            out.append(g)
        out.sort(key=lambda g: -g["node_count"])
        self.extracts["derived_fit_groups"] = {"groups": out, "pending_records": len(pend),
                                               "caveat": "Configured-resource check (CPUs, memory, GPU type/count, simple feature "
                                                         "expressions) per idle-node shape. It ignores GrpTRESRunMins, licenses, "
                                                         "topology, reservation access lists and the scheduler's own ordering."}

    # ---- manifest -------------------------------------------------------------
    def build_manifest(self, plotly_version: str):
        reasons = [r["reason"] for r in self.queue_summary["by_reason"]]
        gpu_types = [r["gpu_type"] for r in self.extracts["derived_capacity"]["gpu_demand"]
                     if r.get("configured") is not None]
        cat = {}
        for t in ("squeue_job", "scontrol_job", "sprio_priority", "sshare_share", "sacctmgr_qos", "sacctmgr_assoc",
                  "scontrol_partition", "scontrol_node", "scontrol_reservation", "sacct_job", "sacct_step",
                  "scontrol_config", "squeue_job_tres", "scontrol_job_tres"):
            cat[t] = {c: {"type": r["data_type"], "unit": r["unit"], "null_means": r["null_means"],
                          "description": r.get("description"), "source_field": r.get("source_field")}
                      for c, r in self.catalog.get(t, {}).items()}
        counts = {
            "jobs": len(self.jobs), "sprio": len(self.sprio), "sshare_rows": len(self.extracts["sshare_accounts"]["rows"]) + len(self.sshare_users),
            "assoc": len(self.extracts["assoc"]), "nodes": len(self.nodes), "partitions": len(self.partitions),
            "qos": len(self.qos), "reservations": len(self.extracts["reservations"]), "sacct_jobs": len(self.sacct_jobs),
            "sacct_steps": self.sacct_step_count, "config_rows": len(self.config_rows),
        }
        self.manifest = {
            "title": self.title or f"{self.cluster} scheduling snapshot",
            "cluster": self.cluster, "slurm_version": self.slurm_version, "schema_version": self.schema_version,
            "bundle": self.bundle, "capture_first": self.capture_first, "capture_last": self.capture_last,
            "capture_ref": self.capture_ref, "tz": self.tz,
            "sources": self.sources, "absent_sources": self.absent, "partial_sources": self.partial,
            "issue_count": len(self.issues), "counts": counts,
            "state_order": STATE_ORDER, "factor_order": FACTOR_ORDER,
            "reason_order": reasons[:8], "reason_all": reasons, "gpu_type_order": gpu_types[:8], "gpu_type_all": gpu_types,
            "weights": self.weights, "catalog": cat,
            "pages": [{"slug": s, "file": f, "title": t, "sources": src} for s, f, t, src, _, _ in PAGES],
            "build_time": int(time.time()), "plotly_version": plotly_version,
            "store_path": str(self.store_path),
        }

    # ---- checks ---------------------------------------------------------------
    def run_checks(self):
        st = self.st
        c = self.checks
        # 2. latest_ views have rows for every present source
        missing = []
        for src in SOURCES:
            if not self.has(src):
                continue
            n = st.one(f"SELECT count(*) FROM core.latest_{PARENT_TABLE[src]}") or 0
            if n == 0 and (self.sources[src].get("item_count") or 0) > 0:
                missing.append(src)
        c.add("latest_ views populated", not missing,
              ("every present source has rows" if not missing else f"no rows for present sources: {missing}")
              + (f"; absent sources: {self.absent}" if self.absent else "; no absent sources")
              + (f"; partial: {self.partial}" if self.partial else ""), fatal=True)
        # 3. row counts vs item_count
        bad = []
        detail = []
        for src in COUNT_CHECK_SOURCES:
            if not self.has(src):
                continue
            n = st.one(f"SELECT count(*) FROM core.latest_{PARENT_TABLE[src]}") or 0
            ic = self.sources[src].get("item_count")
            detail.append(f"{src}={n}/{ic}")
            if ic is not None and n != ic and self.sources[src].get("status") == "ok":
                bad.append(src)
        c.add("row counts vs item_count", not bad, "; ".join(detail) + (f"; mismatches: {bad}" if bad else ""), fatal=True)
        # 4. sprio reconstruction
        if self.has("sprio") and self.sprio:
            total = len(self.sprio)
            within = sum(v for k, v in self.delta_hist.items() if abs(k) <= 2)
            c.add("sprio reconstruction", within / total > 0.99,
                  f"delta histogram {self.delta_hist}; |delta|<=2 on {within}/{total} ({100*within/total:.2f}%)")
        else:
            c.add("sprio reconstruction", None, "sprio absent or empty; skipped")
        # 5. priority agreement
        if self.has("squeue") and self.has("scontrol-job"):
            r = st.scalar_rows("SELECT count(*), count(*) FILTER (WHERE q.priority = c.priority) FROM core.latest_squeue_job q "
                               "JOIN core.latest_scontrol_job c ON c.cluster=q.cluster AND c.job_ref=q.job_ref WHERE q.array_task_id IS NULL")[0]
            c.add("priority agreement squeue=scontrol", r[0] == r[1], f"{r[1]}/{r[0]} plain jobs agree")
        if self.has("sprio") and self.has("scontrol-job"):
            r = st.scalar_rows("SELECT count(*), count(*) FILTER (WHERE s.priority = p.priority) FROM core.latest_sprio_priority s "
                               "JOIN core.latest_scontrol_job_priority_by_partition p ON p.cluster=s.cluster AND p.job_id=s.job_id AND p.partition=s.partition")[0]
            c.add("priority agreement sprio=priority_by_partition", r[0] == r[1], f"{r[1]}/{r[0]} (job_id, partition) pairs agree")
        # 6. fair share agreement
        if self.has("sprio") and self.has("sshare") and self.has("squeue"):
            r = st.scalar_rows("""
                SELECT count(*), count(*) FILTER (WHERE abs(s.fair_share_normalized - sh.fair_share) < 1e-6)
                FROM core.latest_sprio_priority s
                JOIN (SELECT DISTINCT cluster, job_id, assoc_id FROM core.latest_squeue_job) q ON q.cluster=s.cluster AND q.job_id=s.job_id
                JOIN core.latest_sshare_share sh ON sh.cluster=s.cluster AND sh.assoc_id=q.assoc_id""")[0]
            self.fs_check = {"joinable": r[0], "agree": r[1]}
            c.add("fair share agreement sprio=sshare", r[0] == r[1], f"{r[1]}/{r[0]} joinable sprio rows agree")
        else:
            self.fs_check = None
        # 7. partition node counts both ways (store recipe 8)
        if self.has("scontrol-partition") and self.has("scontrol-node"):
            r = st.scalar_rows("""
                SELECT count(*), count(*) FILTER (WHERE p.node_count = pn.c AND pn.c = coalesce(np.c, 0))
                FROM core.latest_scontrol_partition p
                LEFT JOIN (SELECT partition, count(*) c FROM core.latest_scontrol_partition_node GROUP BY 1) pn USING (partition)
                LEFT JOIN (SELECT partition, count(*) c FROM core.latest_scontrol_node_partition GROUP BY 1) np USING (partition)""")[0]
            c.add("partition node counts both ways", r[0] == r[1], f"{r[1]}/{r[0]} partitions agree (TotalNodes = Nodes list = nodes listing the partition)")
        # 8. squeue -> scontrol join
        if self.has("squeue") and self.has("scontrol-job"):
            direct = sum(1 for j in self.jobs if j.get("sc_direct"))
            coll = sum(1 for j in self.jobs if j.get("sc_is_collapsed_record"))
            none = len(self.jobs) - direct - coll
            c.add("squeue rows joined to one scontrol record", none == 0, f"{len(self.jobs)} rows: {direct} direct, {coll} via collapsed array record, {none} unmatched")
        # 9. association share tree (Association Shares page, DESIGN_UPDATES entry J)
        t = getattr(self, "assoc_tree_summary", None)
        if t:
            closed = t["roots_per_cluster_ok"] and not t["unresolved_parents"] and not t["duplicate_accounts"] and not t["cycles"]
            c.add("association tree closed", closed,
                  f"{t['associations']} associations, {t['roots']} root(s) in {len(t['clusters'])} cluster(s), max depth {t['max_depth']}; "
                  f"{t['unresolved_parents']} unresolved parents, {t['duplicate_accounts']} duplicate account rows, {t['cycles']} cycles")
            c.add("share fractions sum to 1 per sibling group", t["groups_bad"] == 0,
                  f"{t['groups_checked'] - t['groups_bad']}/{t['groups_checked']} sibling groups; "
                  f"{t['null_shares']} NULL shares, {t['parent_shares']} 'parent' shares left out of the arithmetic")
            if t["norm_available"]:
                c.add("site % of level = sshare shares_normalized", t["norm_joinable"] == t["norm_agree"],
                      f"{t['norm_agree']}/{t['norm_joinable']} joinable non-root associations agree")
            else:
                c.add("site % of level = sshare shares_normalized", None, "sshare absent; skipped")
        self.manifest["checks"] = self.checks.items

    # ---- output ---------------------------------------------------------------
    def write_data(self):
        data = self.out / "data"
        data.mkdir(parents=True, exist_ok=True)
        for name, obj in self.extracts.items():
            self._write_js(data, name, obj)
        # split terminal-state jobs if jobs.js is too big
        if self.sizes.get("data/jobs.js", 0) > JOBS_SPLIT_BYTES:
            active = [j for j in self.jobs if j.get("state") in ("PENDING", "RUNNING", "COMPLETING", "SUSPENDED", "RESV_DEL_HOLD")]
            done = [j for j in self.jobs if j not in active]
            self._write_js(data, "jobs", active)
            self._write_js(data, "jobs_done", done)
            self.manifest["jobs_split"] = True
        self._write_js(data, "manifest", self.manifest)
        (self.out / "manifest.json").write_text(json.dumps(self.manifest, indent=1, ensure_ascii=False), encoding="utf-8")
        self.sizes["manifest.json"] = (self.out / "manifest.json").stat().st_size

    def _write_js(self, data: Path, name: str, obj):
        if isinstance(obj, list) and len(obj) >= COLUMNAR_MIN_ROWS and all(isinstance(r, dict) for r in obj):
            txt = f"window.SLURMSNAP.{name}=SLURMSNAP.decode({dumps(encode_columnar(obj))});\n"
        else:
            txt = f"window.SLURMSNAP.{name}={dumps(obj)};\n"
        p = data / f"{name}.js"
        p.write_text(txt, encoding="utf-8")
        self.sizes[f"data/{name}.js"] = p.stat().st_size

    def write_assets(self):
        assets = self.out / "assets"
        assets.mkdir(parents=True, exist_ok=True)
        for f in sorted(STATIC.glob("*")):
            if f.is_file():
                shutil.copy(f, assets / f.name)
                self.sizes[f"assets/{f.name}"] = f.stat().st_size
        shutil.copy(VENDOR / "plotly.min.js", assets / "plotly.min.js")
        self.sizes["assets/plotly.min.js"] = (assets / "plotly.min.js").stat().st_size

    def plotly_version(self) -> str:
        head = (VENDOR / "plotly.min.js").read_text(encoding="utf-8", errors="replace")[:400]
        m = re.search(r"plotly\.js v([0-9][0-9A-Za-z.\-]*)", head)
        return m.group(1) if m else "unknown"

    def render_pages(self):
        env = jinja2.Environment(loader=jinja2.FileSystemLoader(str(TEMPLATES)), autoescape=True,
                                 trim_blocks=True, lstrip_blocks=True)
        env.filters["ts"] = lambda e: (dt.datetime.fromtimestamp(e, dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC") if e is not None else "—")
        env.filters["num"] = lambda n: ("—" if n is None else f"{n:,}")
        env.filters["tojs"] = dumps
        nav = [{"slug": s, "file": f, "title": t} for s, f, t, _, _, _ in PAGES]
        for slug, fname, title, srcs, datafiles, script in PAGES:
            if self.manifest.get("jobs_split") and "jobs" in datafiles:
                datafiles = datafiles + ["jobs_done"]
            ctx = {
                "slug": slug, "page_title": title, "nav": nav, "m": self.manifest,
                "sources_used": [self.sources[s] for s in srcs],
                "absent_used": [s for s in srcs if not self.has(s)],
                "partial_used": [s for s in srcs if self.sources[s].get("partial")],
                "data_files": datafiles, "page_script": script,
                "config": self.extracts["config"], "files": self.extracts["files"],
                "checks": self.checks.items, "table_catalog": self.table_catalog,
                "catalog": self.catalog, "sizes": self.sizes,
            }
            html = env.get_template(f"{slug}.html.j2").render(**ctx)
            (self.out / fname).write_text(html, encoding="utf-8")
            self.sizes[fname] = (self.out / fname).stat().st_size

    # ---- main -----------------------------------------------------------------
    def build(self):
        t0 = time.time()
        log(f"slurmsnap site builder: {self.store_path} -> {self.out}")
        log("checks:")
        self.read_meta()
        log(f"  cluster {self.cluster}, Slurm {self.slurm_version}, {len(self.files)} files, "
            f"captured {self.capture_first} .. {self.capture_last} (epoch), absent={self.absent or 'none'}, partial={self.partial or 'none'}")
        self.extract_config()
        self.extract_files()
        self.extract_jobs()
        self.extract_sprio()
        self.extract_sshare()
        self.extract_assoc()
        self.extract_assoc_tree()
        self.extract_qos()
        self.extract_partitions()
        self.extract_nodes()
        self.extract_reservations()
        self.extract_sacct()
        self.extract_derived()
        self.extract_fit_groups()
        self.build_manifest(self.plotly_version())
        self.run_checks()
        self.manifest["fair_share_check"] = self.fs_check
        self.out.mkdir(parents=True, exist_ok=True)
        self.write_assets()
        self.write_data()
        self.render_pages()
        total = sum(self.sizes.values())
        log("output sizes:")
        for k in sorted(self.sizes, key=lambda k: -self.sizes[k]):
            log(f"  {self.sizes[k]:>12,}  {k}")
        log(f"  {total:>12,}  TOTAL ({total/1024/1024:.1f} MiB)")
        self.checks.add("total size under 40 MB", total < SIZE_BUDGET_BYTES, f"{total/1024/1024:.1f} MiB")
        self.manifest["sizes"] = self.sizes
        self.manifest["checks"] = self.checks.items
        (self.out / "manifest.json").write_text(json.dumps(self.manifest, indent=1, ensure_ascii=False), encoding="utf-8")
        self._write_js(self.out / "data", "manifest", self.manifest)
        log(f"done in {time.time() - t0:.1f}s")
        return self.checks.items


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("store")
    ap.add_argument("out_dir")
    ap.add_argument("--tz", default=None, help="IANA zone for the local-time toggle (default: browser zone)")
    ap.add_argument("--title", default=None)
    a = ap.parse_args(argv)
    b = Builder(a.store, Path(a.out_dir), a.tz, a.title)
    items = b.build()
    failed = [i for i in items if i["status"] == "FAIL"]
    if failed:
        log(f"{len(failed)} check(s) FAILED: " + ", ".join(i["name"] for i in failed))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
