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
pytestmark = pytest.mark.skipif(not STORE.exists(), reason="example store not present")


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


def test_schema_major_recorded(built):
    b, out, checks = built
    assert checks["schema version"]["status"] == "ok"
    man = json.loads((out / "manifest.json").read_text())
    assert man["schema_version"].startswith("1.")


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


def test_sprio_reconstruction(built):
    b, out, checks = built
    assert checks["sprio reconstruction"]["status"] == "ok"
    total = sum(b.delta_hist.values())
    within = sum(v for k, v in b.delta_hist.items() if abs(k) <= 2)
    assert within / total > 0.99


def test_priority_agreement(built):
    b, out, checks = built
    assert checks["priority agreement squeue=scontrol"]["status"] == "ok"
    assert checks["priority agreement sprio=priority_by_partition"]["status"] == "ok"


def test_fair_share_agreement(built):
    b, out, checks = built
    assert checks["fair share agreement sprio=sshare"]["status"] == "ok"
    assert b.fs_check["joinable"] > 0 and b.fs_check["agree"] == b.fs_check["joinable"]


def test_partition_node_counts(built):
    b, out, checks = built
    assert checks["partition node counts both ways"]["status"] == "ok"


def test_every_squeue_row_joined(built):
    b, out, checks = built
    assert checks["squeue rows joined to one scontrol record"]["status"] == "ok"
    jobs = read_js(out / "data" / "jobs.js")
    assert len(jobs) == b.sources["squeue"]["item_count"]
    assert all("sc_job_id" in j for j in jobs)
    assert sum(1 for j in jobs if j.get("sc_is_collapsed_record")) + sum(1 for j in jobs if j.get("sc_direct")) == len(jobs)


def test_size_budget_and_layout(built):
    b, out, checks = built
    total = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    assert total < build_site.SIZE_BUDGET_BYTES
    for f in ["index.html", "priority.html", "job.html", "queue.html", "partitions.html", "fairshare.html", "qos.html", "nodes.html", "history.html", "config.html", "manifest.json", "assets/plotly.min.js", "assets/site.css", "assets/site.js"]:
        assert (out / f).exists(), f
    for name in ["manifest", "jobs", "sprio", "sshare_users", "sshare_accounts", "assoc", "qos", "partitions", "nodes", "reservations", "sacct_jobs", "config", "files", "derived_capacity", "derived_rank", "derived_usage_vs_limits", "derived_array", "derived_fit_groups"]:
        p = out / "data" / f"{name}.js"
        assert p.exists(), name
        head = p.read_text(encoding="utf-8")[:80]
        assert head.startswith(f"window.SLURMSNAP.{name}="), head
    html = (out / "index.html").read_text()
    assert "http://" not in html and "https://" not in html.replace("https://claude", "")  # relative links only
    assert "fetch(" not in (out / "assets" / "site.js").read_text()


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
