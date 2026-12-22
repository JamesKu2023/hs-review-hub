"""Unit tests for hs-review-hub v2.2 active-signal linkage (sync_active_signal.py + privacy_check.py).

Run: python3 -m pytest -q tests
All tests work on temporary copies; the real data/ and assets/ are never modified.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYNC = "scripts/sync_active_signal.py"


def _md5(p):
    return hashlib.md5(open(p, "rb").read()).hexdigest()


def _snapshot(root):
    out = {}
    for base in ("data", "assets/charts"):
        d = os.path.join(root, base)
        for f in sorted(os.listdir(d)):
            out[f"{base}/{f}"] = _md5(os.path.join(d, f))
    return out


@pytest.fixture
def repo(tmp_path):
    dst = tmp_path / "hub"
    shutil.copytree(ROOT, dst, ignore=shutil.ignore_patterns(".git", "__pycache__", ".pytest_cache"))
    return str(dst)


def run(args, cwd):
    return subprocess.run([sys.executable] + args, cwd=cwd, capture_output=True, text=True)


def jload(root, rel):
    with open(os.path.join(root, rel), encoding="utf-8") as f:
        return json.load(f)


def jsave(root, rel, obj):
    with open(os.path.join(root, rel), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)


BASE_SHORT = ["upsert", "--signal-id", "ENA_T1", "--symbol", "ENAUSDT", "--tf", "15m", "--direction", "short",
              "--stage", "stage_first_entry_hint", "--entry", "0.12284", "--stop", "0.12580", "--tp1", "0.11751",
              "--market-regime", "with_btc"]


def upsert(repo, *extra, base=None):
    return run([SYNC] + (base or BASE_SHORT) + list(extra), repo)


# ------------------------------------------------------------------ shipped data
def test_shipped_active_signals_empty_and_schema():
    a = jload(ROOT, "data/active_signals.json")
    assert a["schema_version"] == "2.2"
    assert a["signals"] == []  # 绝不编造假信号
    assert len(jload(ROOT, "data/review_ledger.json")["cases"]) >= 48


def test_privacy_guard_passes_on_repo():
    r = run(["scripts/privacy_check.py"], ROOT)
    assert r.returncode == 0, r.stdout + r.stderr


# ------------------------------------------------------------------ upsert + verdicts
def test_upsert_pass_writes_eval(repo):
    r = upsert(repo)
    assert r.returncode == 0, r.stderr
    a = jload(repo, "data/active_signals.json")
    assert len(a["signals"]) == 1
    s = a["signals"][0]
    assert s["rr"] == 1.8
    ev = s["pre_trade_eval"]
    assert ev["verdict"] == "pass"
    assert len(ev["similar_case_ids"]) == 3
    assert run(["scripts/privacy_check.py"], repo).returncode == 0


def test_upsert_update_same_id_no_duplicate(repo):
    assert upsert(repo).returncode == 0
    first = jload(repo, "data/active_signals.json")["signals"][0]["detected_at_bj"]
    r = upsert(repo, "--stage", "retest_ready")
    assert r.returncode == 0 and "update" in r.stdout
    sigs = jload(repo, "data/active_signals.json")["signals"]
    assert len(sigs) == 1 and sigs[0]["stage"] == "retest_ready"
    assert sigs[0]["detected_at_bj"] == first


def test_verdict_half_size_single_red(repo):
    r = upsert(repo, "--defect-flags", "weak_pattern")
    assert r.returncode == 0
    ev = jload(repo, "data/active_signals.json")["signals"][0]["pre_trade_eval"]
    assert ev["verdict"] == "half_size"
    assert "weak_pattern_chase" in ev["matched_rules"]


def test_verdict_half_size_counter_cluster(repo):
    base = ["upsert", "--signal-id", "ETC_T1", "--symbol", "ETCUSDT", "--tf", "15m", "--direction", "long",
            "--stage", "stage_first_entry_hint", "--entry", "20", "--stop", "19.5", "--tp1", "21.2",
            "--market-regime", "counter_btc", "--cluster-count", "5"]
    assert upsert(repo, base=base).returncode == 0
    ev = jload(repo, "data/active_signals.json")["signals"][0]["pre_trade_eval"]
    assert ev["verdict"] == "half_size"
    assert ev["rr"] == 2.4
    assert {"counter_trend_cluster", "cluster_overexposure"} <= set(ev["matched_rules"])


def test_verdict_skip_two_core_red(repo):
    r = upsert(repo, "--defect-flags", "weak_pattern", "--market-regime", "counter_btc")
    assert r.returncode == 0
    assert jload(repo, "data/active_signals.json")["signals"][0]["pre_trade_eval"]["verdict"] == "skip"


def test_verdict_skip_rr_below_one_long_mirror(repo):
    base = ["upsert", "--signal-id", "L_T1", "--symbol", "SOLUSDT", "--tf", "1H", "--direction", "long",
            "--stage", "retest_ready", "--entry", "100", "--stop", "95", "--tp1", "104"]
    assert upsert(repo, base=base).returncode == 0
    ev = jload(repo, "data/active_signals.json")["signals"][0]["pre_trade_eval"]
    assert ev["rr"] == 0.8 and ev["verdict"] == "skip"


def test_verdict_skip_near_fib10(repo):
    assert upsert(repo, "--remaining-to-fib10-pct", "12").returncode == 0
    ev = jload(repo, "data/active_signals.json")["signals"][0]["pre_trade_eval"]
    assert ev["verdict"] == "skip"
    assert any("空间近尽" in x for x in ev["reasons"])


def test_verdict_half_size_first_break_prep(repo):
    base = BASE_SHORT.copy()
    base[base.index("--stage") + 1] = "first_break_prep"
    assert upsert(repo, base=base).returncode == 0
    assert jload(repo, "data/active_signals.json")["signals"][0]["pre_trade_eval"]["verdict"] == "half_size"


def test_steep_angle_auto_flag(repo):
    assert upsert(repo, "--neckline-angle-deg", "-18").returncode == 0
    ev = jload(repo, "data/active_signals.json")["signals"][0]["pre_trade_eval"]
    assert "weak_pattern_chase" in ev["matched_rules"] and ev["verdict"] == "half_size"


def test_upsert_rejects_bad_inputs(repo):
    before = _snapshot(repo)
    assert upsert(repo, "--defect-flags", "not_a_flag").returncode == 2
    bad = BASE_SHORT.copy()
    bad[bad.index("--symbol") + 1] = "亏损 35 USDT"
    assert upsert(repo, base=bad).returncode == 2
    bad2 = BASE_SHORT.copy()
    bad2[1] = "--signal-id"
    bad2[bad2.index("--signal-id") + 1] = "bad id with spaces"
    assert upsert(repo, base=bad2).returncode == 2
    assert upsert(repo, "--chart-path", "/Users/someone/x.png").returncode == 2
    assert _snapshot(repo) == before


def test_dry_run_never_writes(repo):
    before = _snapshot(repo)
    r = upsert(repo, "--dry-run")
    assert r.returncode == 0 and "DRY-RUN" in r.stdout
    r = run([SYNC, "--dry-run"] + BASE_SHORT, repo)
    assert r.returncode == 0
    assert _snapshot(repo) == before


# ------------------------------------------------------------------ close
def test_close_without_archive_only_removes(repo):
    upsert(repo)
    ledger_before = _md5(os.path.join(repo, "data/review_ledger.json"))
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "tp1"], repo)
    assert r.returncode == 0
    assert jload(repo, "data/active_signals.json")["signals"] == []
    assert _md5(os.path.join(repo, "data/review_ledger.json")) == ledger_before


def test_close_archive_flows_back_with_eval_and_is_idempotent(repo):
    upsert(repo, "--chart-path", "assets/charts/T01_01.jpg")
    orig = {c["case_id"]: c for c in jload(repo, "data/review_ledger.json")["cases"]}
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "tp1", "--net-r", "2.0", "--archive"], repo)
    assert r.returncode == 0, r.stdout + r.stderr
    assert jload(repo, "data/active_signals.json")["signals"] == []
    cases = jload(repo, "data/review_ledger.json")["cases"]
    assert len(cases) == len(orig) + 1
    new = [c for c in cases if c.get("source_signal_id") == "ENA_T1"][0]
    assert new["pre_trade_eval"]["verdict"] == "pass"
    assert new["outcome"] == "tp1" and new["category"] == "good_practice"
    assert new["r_multiple"] == "+2.0R"
    assert new["images"] and os.path.isfile(os.path.join(repo, new["images"][0]))
    for c in cases:
        if c["case_id"] in orig:
            assert c == orig[c["case_id"]]
    assert run(["scripts/privacy_check.py"], repo).returncode == 0
    # 幂等：重复 close 不重复归档、不报错
    snap = _snapshot(repo)
    r2 = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "tp1", "--net-r", "2.0", "--archive"], repo)
    assert r2.returncode == 0 and "SKIP" in r2.stdout
    assert _snapshot(repo) == snap
    assert len(jload(repo, "data/review_ledger.json")["cases"]) == len(orig) + 1


def test_close_archive_stop_loss_negative_r(repo):
    upsert(repo, "--defect-flags", "weak_pattern")
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "stop_loss", "--archive",
             "--error-tags", "weak_pattern_chase"], repo)
    assert r.returncode == 0, r.stdout + r.stderr
    new = [c for c in jload(repo, "data/review_ledger.json")["cases"] if c.get("source_signal_id") == "ENA_T1"][0]
    assert new["category"] == "failure_lesson" and new["r_multiple"] == "-1.0R"
    assert new["pre_trade_eval"]["verdict"] == "half_size"
    assert run(["scripts/privacy_check.py"], repo).returncode == 0


def test_close_dry_run_never_writes(repo):
    upsert(repo)
    before = _snapshot(repo)
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "stop_loss", "--archive", "--dry-run"], repo)
    assert r.returncode == 0 and "DRY-RUN" in r.stdout
    assert _snapshot(repo) == before


def test_close_unknown_signal_noop(repo):
    before = _snapshot(repo)
    r = run([SYNC, "close", "--signal-id", "NOPE_1", "--outcome", "tp1", "--archive"], repo)
    assert r.returncode == 0 and "SKIP" in r.stdout
    assert _snapshot(repo) == before


def test_close_rejects_privacy_note(repo):
    upsert(repo)
    before = _snapshot(repo)
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "tp1", "--archive", "--note", "盈利 25 USDT"], repo)
    assert r.returncode == 2
    assert _snapshot(repo) == before


# ------------------------------------------------------------------ privacy_check on active_signals.json
def _pc(repo):
    return run(["scripts/privacy_check.py"], repo)


def test_pc_rejects_amount_leak(repo):
    upsert(repo)
    a = jload(repo, "data/active_signals.json")
    a["signals"][0]["pre_trade_eval"]["reasons"].append("账户余额 286.60 USDT")
    jsave(repo, "data/active_signals.json", a)
    r = _pc(repo)
    assert r.returncode == 1 and "LEAK" in r.stdout


def test_pc_rejects_forbidden_key(repo):
    upsert(repo)
    a = jload(repo, "data/active_signals.json")
    a["signals"][0]["qty"] = 12
    jsave(repo, "data/active_signals.json", a)
    r = _pc(repo)
    assert r.returncode == 1
    assert "禁止的隐私字段名" in r.stdout or "未定义字段" in r.stdout


def test_pc_rejects_uid_order_and_path(repo):
    for leak in ("UID: 12345678", "订单号: 998877665", "/Users/a1-6/Documents/x.png"):
        upsert(repo)
        a = jload(repo, "data/active_signals.json")
        a["signals"][0]["pre_trade_eval"]["reasons"] = [leak]
        jsave(repo, "data/active_signals.json", a)
        assert _pc(repo).returncode == 1, leak


def test_pc_rejects_bad_schema(repo):
    upsert(repo)
    a = jload(repo, "data/active_signals.json")
    a["signals"][0]["stage"] = "whatever"
    jsave(repo, "data/active_signals.json", a)
    assert _pc(repo).returncode == 1
    a["signals"][0]["stage"] = "retest_ready"
    a["signals"][0]["pre_trade_eval"]["verdict"] = "maybe"
    jsave(repo, "data/active_signals.json", a)
    assert _pc(repo).returncode == 1
    a["schema_version"] = "2.1"
    a["signals"][0]["pre_trade_eval"]["verdict"] = "pass"
    jsave(repo, "data/active_signals.json", a)
    assert _pc(repo).returncode == 1


def test_pc_rejects_duplicate_signal_id_and_missing_chart(repo):
    upsert(repo)
    a = jload(repo, "data/active_signals.json")
    a["signals"].append(dict(a["signals"][0]))
    jsave(repo, "data/active_signals.json", a)
    assert _pc(repo).returncode == 1
    a["signals"] = a["signals"][:1]
    a["signals"][0]["chart_path"] = "assets/charts/DOES_NOT_EXIST.jpg"
    jsave(repo, "data/active_signals.json", a)
    assert _pc(repo).returncode == 1
