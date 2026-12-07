"""Builds the site from the example store and asserts the automated checks of design §9, then the
degradation cases: an absent (failed) sprio file, a partial file, and an idle cluster (empty squeue)."""
from __future__ import annotations

import json
import re
import shutil
import sys
from pathlib import Path

import duckdb
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import build_site  # noqa: E402

STORE = ROOT / "input_example_01" / "cnh_store.duckdb"
needs_store = pytest.mark.skipif(not STORE.exists(), reason="example store not present")


def read_js(path: Path):
    txt = path.read_text(encoding="utf-8")
    body = txt[txt.index("=") + 1:].strip().rstrip(";")
    m = re.match(r"SLURMSNAP\.decode\((.*)\)$", body, re.S)
    if m:
        return build_site.decode_columnar(json.loads(m.group(1)))
    return json.loads(body)


@pytest.fixture(scope="session")
def built(tmp_path_factory):
    out = tmp_path_factory.mktemp("site")
    b = build_site.Builder(str(STORE), out, "America/New_York", None)
    items = b.build()
    return b, out, {i["name"]: i for i in items}


@needs_store
def test_schema_major_recorded(built):
    b, out, checks = built
    assert checks["schema version"]["status"] == "ok"
    man = json.loads((out / "manifest.json").read_text())
    assert man["schema_version"].startswith("1.")


@needs_store
def test_row_counts_match_item_count(built):
    b, out, checks = built
    assert checks["row counts vs item_count"]["status"] == "ok"
    con = duckdb.connect(str(STORE), read_only=True)
    for src in build_site.COUNT_CHECK_SOURCES:
        ic = con.execute("SELECT item_count FROM meta.source_file WHERE source = ? AND ingest_status IN ('ok','partial') AND exit_status = 0 ORDER BY captured_at DESC LIMIT 1", [src]).fetchone()
        if ic is None:
            continue
        n = con.execute(f"SELECT count(*) FROM core.latest_{build_site.PARENT_TABLE[src]}").fetchone()[0]
        assert n == ic[0], src


@needs_store
def test_sprio_reconstruction(built):
    b, out, checks = built
    assert checks["sprio reconstruction"]["status"] == "ok"
    total = sum(b.delta_hist.values())
    within = sum(v for k, v in b.delta_hist.items() if abs(k) <= 2)
    assert within / total > 0.99


@needs_store
def test_priority_agreement(built):
    b, out, checks = built
    assert checks["priority agreement squeue=scontrol"]["status"] == "ok"
    assert checks["priority agreement sprio=priority_by_partition"]["status"] == "ok"


@needs_store
def test_fair_share_agreement(built):
    b, out, checks = built
    assert checks["fair share agreement sprio=sshare"]["status"] == "ok"
    assert b.fs_check["joinable"] > 0 and b.fs_check["agree"] == b.fs_check["joinable"]


@needs_store
def test_partition_node_counts(built):
    b, out, checks = built
    assert checks["partition node counts both ways"]["status"] == "ok"


@needs_store
def test_every_squeue_row_joined(built):
    b, out, checks = built
    assert checks["squeue rows joined to one scontrol record"]["status"] == "ok"
    jobs = read_js(out / "data" / "jobs.js")
    assert len(jobs) == b.sources["squeue"]["item_count"]
    assert all("sc_job_id" in j for j in jobs)
    assert sum(1 for j in jobs if j.get("sc_is_collapsed_record")) + sum(1 for j in jobs if j.get("sc_direct")) == len(jobs)


@needs_store
def test_size_budget_and_layout(built):
    b, out, checks = built
    total = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    assert total < build_site.SIZE_BUDGET_BYTES
    for f in ["index.html", "priority.html", "job.html", "queue.html", "partitions.html", "fairshare.html", "shares.html", "qos.html", "nodes.html", "history.html", "config.html", "manifest.json", "assets/plotly.min.js", "assets/site.css", "assets/site.js"]:
        assert (out / f).exists(), f
    for name in ["manifest", "jobs", "sprio", "sshare_users", "sshare_accounts", "assoc", "qos", "partitions", "nodes", "reservations", "sacct_jobs", "config", "files", "derived_capacity", "derived_rank", "derived_usage_vs_limits", "derived_array", "derived_fit_groups"]:
        p = out / "data" / f"{name}.js"
        assert p.exists(), name
        head = p.read_text(encoding="utf-8")[:80]
        assert head.startswith(f"window.SLURMSNAP.{name}="), head
    html = (out / "index.html").read_text()
    assert "http://" not in html and "https://" not in html.replace("https://claude", "")  # relative links only
    assert "fetch(" not in (out / "assets" / "site.js").read_text()


@needs_store
def test_no_failed_checks(built):
    b, out, checks = built
    assert not [c for c in checks.values() if c["status"] == "FAIL"]


# --------------------------------------------------------------------- degradation (scratch copies)

def scratch(tmp_path: Path, sql: list[str]) -> Path:
    p = tmp_path / "scratch.duckdb"
    shutil.copy(STORE, p)
    con = duckdb.connect(str(p))
    for s in sql:
        con.execute(s)
    con.close()
    return p


@needs_store
def test_absent_sprio(tmp_path):
    p = scratch(tmp_path, ["UPDATE meta.source_file SET ingest_status = 'failed' WHERE source = 'sprio'"])
    out = tmp_path / "site"
    b = build_site.Builder(str(p), out, None, None)
    items = b.build()
    assert "sprio" in b.absent
    assert not [i for i in items if i["status"] == "FAIL"]
    man = json.loads((out / "manifest.json").read_text())
    assert man["sources"]["sprio"]["present"] is False
    html = (out / "priority.html").read_text()
    assert "Degraded page" in html and "sprio" in html
    assert read_js(out / "data" / "sprio.js") == []


@needs_store
def test_partial_file(tmp_path):
    p = scratch(tmp_path, [
        "UPDATE meta.source_file SET ingest_status = 'partial' WHERE source = 'sacct'",
        "INSERT INTO meta.parse_issue (issue_id, run_id, bundle_id, file_id, position, field, severity, code, detail, action) "
        "SELECT 999999, 1, 1, file_id, '42', NULL, 'error', 'missing_key', 'test row without a key', 'row kept in raw only' FROM meta.source_file WHERE source = 'sacct'",
    ])
    out = tmp_path / "site"
    b = build_site.Builder(str(p), out, None, None)
    items = b.build()
    assert "sacct" in b.partial
    assert not [i for i in items if i["status"] == "FAIL"]
    html = (out / "history.html").read_text()
    assert "Partial source" in html
    files = read_js(out / "data" / "files.js")
    assert any(i["code"] == "missing_key" for i in files["issues"])


@needs_store
def test_idle_cluster(tmp_path):
    tables = ["squeue_job_tres", "squeue_job_node", "squeue_job_partition", "squeue_job_dependency", "squeue_job",
              "sprio_priority", "scontrol_job_tres", "scontrol_job_node", "scontrol_job_partition", "scontrol_job_dependency",
              "scontrol_job_priority_by_partition", "scontrol_job_allocation", "scontrol_job"]
    p = scratch(tmp_path, [f"DELETE FROM core.{t}" for t in tables] + [
        "UPDATE meta.source_file SET item_count = 0 WHERE source IN ('squeue', 'sprio', 'scontrol-job')"])
    out = tmp_path / "site"
    b = build_site.Builder(str(p), out, None, None)
    items = b.build()
    assert not [i for i in items if i["status"] == "FAIL"]
    assert read_js(out / "data" / "jobs.js") == []
    summary = read_js(out / "data" / "derived_queue_summary.js")
    assert summary["pending"] == 0 and summary["running"] == 0
    for f in ["index.html", "priority.html", "job.html", "queue.html"]:
        assert (out / f).exists()


# --------------------------------------------------------------------- association share tree (DESIGN_UPDATES J)

def old_report_oracle(text: str) -> list[dict]:
    """Independent port of the arithmetic of slurm_shares_html.py (parse_associations + compute_shares): the tree is
    rebuilt from the leading spaces of sacctmgr's `tree` text with an ancestor stack, then level totals and the two
    fractions are computed top-down. Returns the rows in input order."""
    lines = text.splitlines()
    start = next(i for i, ln in enumerate(lines) if ln.startswith("Cluster|Account")) + 1
    roots, stack, flat = [], [], []
    for ln in lines[start:]:
        if not ln.strip():
            continue
        cluster, account_raw, user, share = ln.split("|")[:4]
        node = {"depth": len(account_raw) - len(account_raw.lstrip(" ")), "share": float(share), "children": []}
        while stack and stack[-1]["depth"] >= node["depth"]:
            stack.pop()
        (stack[-1]["children"] if stack else roots).append(node)
        stack.append(node)
        flat.append(node)

    def rec(node, parent_global):
        node["local"] = node["share"] / node["total"] if node["total"] else 0.0
        node["global"] = parent_global * node["local"]
        total = sum(c["share"] for c in node["children"])
        for c in node["children"]:
            c["total"] = total
            rec(c, node["global"])

    top = sum(r["share"] for r in roots)
    for r in roots:
        r["total"] = top
        rec(r, 1.0)
    return flat


def tree_text(rows: list[dict], qos_lists: list[list]) -> str:
    out = ["Cluster|Account|User|Share|QOS"]
    for r in rows:
        out.append(f"clusterA|{' ' * r['depth']}{r['account']}|{r.get('user', '')}|{r['shares_raw']}|{','.join(qos_lists[r['qos']])}")
    return "\n".join(out) + "\n"


def assert_matches_oracle(rows, qos_lists, tmp_path):
    p = tmp_path / "tree.txt"
    p.write_text(tree_text(rows, qos_lists), encoding="utf-8")
    want = old_report_oracle(p.read_text(encoding="utf-8"))
    assert len(want) == len(rows)
    for r, w in zip(rows, want):
        assert r["depth"] == w["depth"]
        assert r["shares_raw"] == w["share"]
        assert r["level_total"] == w["total"]
        assert r["local_frac"] == pytest.approx(w["local"], abs=1e-12)
        assert r["global_frac"] == pytest.approx(w["global"], abs=1e-12)


def A(i, account, user=None, parent=None, shares=1, partition=None, cluster="clusterA"):
    return {"cluster": cluster, "assoc_id": i, "item_no": i, "account": account, "user_name": user,
            "partition": partition, "parent_account": parent, "shares_raw": shares}


DEEP = [
    A(1, "root"),
    A(2, "root", user="root"),                       # a user directly under the root
    A(3, "acct_a", parent="root", shares=59),
    A(4, "acct_a", user="alice"),
    A(5, "acct_a1", parent="acct_a", shares=3),
    A(6, "acct_a2", parent="acct_a1", shares=5),
    A(7, "acct_a3", parent="acct_a2", shares=2),     # depth 4
    A(8, "acct_a3", user="bob"),                     # depth 5
    A(9, "acct_a3", user="bob", partition="p1"),     # the same (account, user) for one partition: its own sibling
    A(10, "acct_a2", user="carol", shares=6),
    A(11, "acct_b", parent="root", shares=40),
]


def test_assoc_tree_synthetic_deep(tmp_path):
    rows, qos_lists, s = build_site.assoc_tree_rows(list(reversed(DEEP)), {i: ["normal"] for i in range(1, 12)} | {11: ["normal", "long"]})
    by = {r["id"]: r for r in rows}
    assert [r["id"] for r in rows] == list(range(1, 12))            # depth-first, siblings by item_no
    assert [by[i]["depth"] for i in range(1, 12)] == [0, 1, 1, 2, 2, 3, 4, 5, 5, 4, 1]
    assert [by[i].get("parent") for i in range(1, 12)] == [None, 1, 1, 3, 3, 5, 6, 7, 7, 6, 1]
    assert [by[i]["level_total"] for i in range(1, 12)] == [1, 100, 100, 4, 4, 5, 8, 2, 2, 8, 100]
    local = {1: 1.0, 2: 0.01, 3: 0.59, 4: 0.25, 5: 0.75, 6: 1.0, 7: 0.25, 8: 0.5, 9: 0.5, 10: 0.75, 11: 0.40}
    glob = {1: 1.0, 2: 0.01, 3: 0.59, 4: 0.1475, 5: 0.4425, 6: 0.4425, 7: 0.110625, 8: 0.0553125, 9: 0.0553125, 10: 0.331875, 11: 0.40}
    for i in range(1, 12):
        assert by[i]["local_frac"] == pytest.approx(local[i], abs=1e-12), i
        assert by[i]["global_frac"] == pytest.approx(glob[i], abs=1e-12), i
    assert {i: by[i]["n_users"] for i in (1, 3, 5, 6, 7, 11)} == {1: 5, 3: 4, 5: 3, 6: 3, 7: 2, 11: 0}
    assert "n_users" not in by[8]
    assert by[9]["partition"] == "p1" and "partition" not in by[8]
    assert qos_lists[by[11]["qos"]] == ["normal", "long"] and qos_lists[by[2]["qos"]] == ["normal"]
    assert s["max_depth"] == 5 and s["accounts"] == 6 and s["users"] == 5 and s["roots"] == 1
    assert s["top_level_shares"] == 100 and s["max_global"] == pytest.approx(0.59)
    assert s["groups_bad"] == 0 and s["unresolved_parents"] == 0 and s["cycles"] == 0 and s["roots_per_cluster_ok"]
    assert_matches_oracle(rows, qos_lists, tmp_path)


def test_assoc_tree_null_and_sentinel():
    src = [
        A(1, "root"),
        A(2, "acct_a", parent="root", shares=10),
        A(3, "acct_b", parent="root", shares=30),
        A(4, "acct_a", user="alice", shares=None),                              # NULL: not in this file
        A(5, "acct_a", user="bob", shares=3),
        A(6, "acct_b", user="carol", shares=2),
        A(7, "acct_b", user="dave", shares=6),
        A(8, "acct_c", parent="acct_b", shares=build_site.SHARES_PARENT_SENTINEL),  # Fairshare=parent
        A(9, "acct_c", user="erin", shares=1),
        A(10, "nowhere", parent="missing", shares=1),                           # parent does not resolve: shown as a root
    ]
    rows, _, s = build_site.assoc_tree_rows(src)
    by = {r["id"]: r for r in rows}
    # the group holding the NULL share has no total and no fractions, for the valid sibling too
    for i in (4, 5):
        assert "level_total" not in by[i] and "local_frac" not in by[i] and "global_frac" not in by[i]
    assert "shares_raw" not in by[4] and by[5]["shares_raw"] == 3
    # the group holding the sentinel likewise, and nothing below the sentinel row has a cluster fraction
    for i in (6, 7, 8):
        assert "level_total" not in by[i] and "local_frac" not in by[i]
    assert by[8]["parent_share"] is True
    assert by[9]["level_total"] == 1 and by[9]["local_frac"] == 1.0 and "global_frac" not in by[9]
    # groups without a bad share are unchanged; the unresolved row joins the root group of its cluster
    assert by[10]["depth"] == 0 and by[10].get("parent") is None
    assert by[1]["level_total"] == 2 and by[1]["global_frac"] == 0.5   # two roots share the top level, as in the old report
    assert by[2]["level_total"] == 40 and by[2]["local_frac"] == 0.25 and by[2]["global_frac"] == pytest.approx(0.125)
    assert by[3]["local_frac"] == 0.75 and by[3]["global_frac"] == pytest.approx(0.375)
    assert s["null_shares"] == 1 and s["parent_shares"] == 1 and s["unresolved_parents"] == 1
    assert s["top_level_shares"] == 40 and not s["roots_per_cluster_ok"]


def test_assoc_tree_cycle_and_clusters():
    src = [A(1, "root"), A(2, "x", parent="y"), A(3, "y", parent="x"), A(4, "y", user="zed"),
           A(5, "root", cluster="clusterB"), A(6, "root", user="amy", cluster="clusterB")]
    rows, _, s = build_site.assoc_tree_rows(src)
    assert len(rows) == 6 and s["cycles"] == 1 and not s["roots_per_cluster_ok"]
    by = {r["id"]: r for r in rows}
    assert by[6]["parent"] == 5 and by[6]["local_frac"] == 1.0      # parents are resolved within a cluster
    assert by[4]["parent"] == 3


@needs_store
def test_assoc_tree_example(built, tmp_path):
    b, out, checks = built
    for name in ("association tree closed", "share fractions sum to 1 per sibling group", "site % of level = sshare shares_normalized"):
        assert checks[name]["status"] == "ok", name
    rows = read_js(out / "data" / "assoc_tree_rows.js")
    tree = read_js(out / "data" / "assoc_tree.js")
    con = duckdb.connect(str(STORE), read_only=True)
    n, users = con.execute("SELECT count(*), count(user_name) FROM core.latest_sacctmgr_assoc").fetchone()
    assert len(rows) == n == tree["summary"]["associations"]
    assert tree["summary"]["users"] == users and tree["summary"]["accounts"] == n - users
    assert tree["present"] is True
    assert_matches_oracle(rows, tree["qos_lists"], tmp_path)   # the old report's arithmetic on the same tree


@needs_store
def test_absent_assoc(tmp_path):
    p = scratch(tmp_path, ["UPDATE meta.source_file SET ingest_status = 'failed' WHERE source = 'sacctmgr-assoc'"])
    out = tmp_path / "site"
    b = build_site.Builder(str(p), out, None, None)
    items = b.build()
    assert "sacctmgr-assoc" in b.absent
    assert not [i for i in items if i["status"] == "FAIL"]
    html = (out / "shares.html").read_text()
    assert "Degraded page" in html and "sacctmgr-assoc" in html
    assert read_js(out / "data" / "assoc_tree_rows.js") == []
    assert read_js(out / "data" / "assoc_tree.js")["present"] is False
