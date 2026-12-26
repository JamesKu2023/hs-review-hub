"""Unit tests for hs-review-hub v2.2 active-signal linkage (sync_active_signal.py + privacy_check.py).

Run: python3 -m pytest -q tests
All tests work on temporary copies; the real data/ and assets/ are never modified.
Live repo active_signals.json may be empty or contain real in-flight signals; tests must
not assume the shipped list is always [].
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYNC = "scripts/sync_active_signal.py"
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import privacy_check as pc  # noqa: E402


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


def active_signals(root):
    return jload(root, "data/active_signals.json")["signals"]


def signal_ids(root):
    return [s.get("signal_id") for s in active_signals(root)]


def signal_by_id(root, signal_id):
    matches = [s for s in active_signals(root) if s.get("signal_id") == signal_id]
    assert len(matches) == 1, (signal_id, signal_ids(root))
    return matches[0]


def pin_rule_status(root, tag, status):
    """Pin one radar light in the temporary copy.

    data/lesson_rules.json is rewritten by Track A sync as cases age: a core
    tag can move red -> green when it leaves the recent-10 window and hits_7d
    drops below 2. Verdict tests that mean "this core defect is currently red"
    must not read the live radar color. Production evaluate() is unchanged.
    """
    obj = jload(root, "data/lesson_rules.json")
    found = False
    for rule in obj["rules"]:
        if rule.get("tag") == tag:
            rule["status"] = status
            found = True
    assert found, tag
    jsave(root, "data/lesson_rules.json", obj)


def empty_active_signals(root):
    """Isolate empty-state checks from whatever live signals the repo currently ships."""
    obj = jload(root, "data/active_signals.json")
    obj["signals"] = []
    jsave(root, "data/active_signals.json", obj)


ACTIVE_REQUIRED = (
    "signal_id", "symbol", "exchange", "tf", "direction", "stage",
    "entry_price", "stop_loss", "detected_at_bj", "pre_trade_eval",
)
ACTIVE_ALLOWED = set(ACTIVE_REQUIRED) | {
    "tp1", "rr", "neckline_angle_deg", "market_regime", "cluster_count",
    "remaining_to_fib10_pct", "defect_flags", "chart_path",
}
ACTIVE_STAGES = {"first_break_prep", "stage_first_entry_hint", "retest_ready"}
ACTIVE_REGIMES = {"with_btc", "counter_btc", "neutral"}
ACTIVE_DEFECTS = {
    "steep_neckline", "downtrend_bounce", "weak_pattern", "low_liquidity",
    "fake_volume", "chasing_away", "near_fib10",
}
VERDICTS = {"pass", "half_size", "skip"}
EVAL_REQUIRED = ("verdict", "matched_rules", "reasons", "similar_case_ids")
FORBIDDEN_KEYS = re.compile(
    r"^(balance|equity|wallet|pnl_usd|pnl_usdt|realized_pnl|unrealized_pnl|qty|quantity|contracts|"
    r"position_size|size_usd|margin_usd|uid|user_id|order_id|orderid|api_key|api_secret|secret|token|"
    r"email|phone|mobile|account_id|accountid)$",
    re.I,
)
PII_PATTERNS = (
    ("email", re.compile(r"[\w.+-]+@[\w-]+\.[A-Za-z]{2,}")),
    ("uid", re.compile(r"\bUID\b\s*[:：=#]\s*\d+", re.I)),
    ("api_key", re.compile(
        r"(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|"
        r"(?:api[_\s-]?key|api[_\s-]?secret|secret[_\s-]?key|access[_\s-]?token)\s*[:：=]\s*['\"]?[A-Za-z0-9_\-]{16,})",
        re.I)),
    ("phone", re.compile(r"(电话|手机|phone|mobile)\s*[:：=]?\s*\+?\d[\d\-\s]{6,}", re.I)),
    ("local_path", re.compile(r"(/Users/[^\s\"']+|/home/[^\s/\"']+/|[A-Za-z]:\\\\[^\s\"']+)")),
)


def _walk_keys_and_strings(obj, path=""):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield ("key", str(k), f"{path}.{k}")
            yield from _walk_keys_and_strings(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _walk_keys_and_strings(v, f"{path}[{i}]")
    elif isinstance(obj, str):
        yield ("str", obj, path)


def assert_active_signals_public_schema(obj, root):
    """Schema + public-field whitelist + privacy red lines for [] and non-empty lists."""
    assert isinstance(obj, dict)
    assert obj.get("schema_version") == "2.2"
    assert isinstance(obj.get("updated_at_bj"), str) and obj["updated_at_bj"]
    extra_top = set(obj) - {"schema_version", "updated_at_bj", "signals"}
    assert not extra_top, extra_top
    sigs = obj.get("signals")
    assert isinstance(sigs, list)

    ids = set()
    for i, s in enumerate(sigs):
        assert isinstance(s, dict), i
        sid = s.get("signal_id", f"#{i}")
        missing = [k for k in ACTIVE_REQUIRED if k not in s]
        assert not missing, (sid, missing)
        extra = set(s) - ACTIVE_ALLOWED
        assert not extra, (sid, extra)
        assert sid not in ids, sid
        ids.add(sid)
        assert re.match(r"^[A-Za-z0-9_.:\-]{3,120}$", str(sid)), sid
        assert isinstance(s["symbol"], str) and s["symbol"]
        assert s.get("exchange") in ("binance", "okx")
        assert s.get("tf") in ("15m", "1H", "4H")
        assert s.get("direction") in ("short", "long")
        assert s.get("stage") in ACTIVE_STAGES
        if "market_regime" in s:
            assert s.get("market_regime") in ACTIVE_REGIMES
        flags = s.get("defect_flags") or []
        assert isinstance(flags, list)
        for f in flags:
            assert f in ACTIVE_DEFECTS, (sid, f)
        for k in ("entry_price", "stop_loss"):
            v = s.get(k)
            assert isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0, (sid, k, v)
        for k in ("tp1", "rr", "neckline_angle_deg", "remaining_to_fib10_pct", "cluster_count"):
            v = s.get(k)
            if v is not None:
                assert isinstance(v, (int, float)) and not isinstance(v, bool), (sid, k, v)
        cp = s.get("chart_path")
        if cp is not None:
            assert isinstance(cp, str) and cp.startswith("assets/charts/") and ".." not in cp
            assert os.path.isfile(os.path.join(root, cp)), cp
        ev = s.get("pre_trade_eval")
        assert isinstance(ev, dict), sid
        for k in EVAL_REQUIRED:
            assert k in ev, (sid, k)
        assert ev.get("verdict") in VERDICTS
        for k in ("matched_rules", "reasons", "similar_case_ids"):
            assert isinstance(ev.get(k), list), (sid, k)

    findings = []
    pc.scan_json(obj, "active_signals.json", findings)
    assert findings == [], findings
    for kind, val, path in _walk_keys_and_strings(obj):
        if kind == "key":
            assert not FORBIDDEN_KEYS.match(val), (path, val)
        else:
            for name, pat in PII_PATTERNS:
                m = pat.search(val)
                assert m is None, (name, path, m.group(0) if m else None)


# ------------------------------------------------------------------ shipped data
def test_shipped_active_signals_schema_and_privacy():
    a = jload(ROOT, "data/active_signals.json")
    assert_active_signals_public_schema(a, ROOT)
    assert len(jload(ROOT, "data/review_ledger.json")["cases"]) >= 48


def test_empty_active_signals_schema_and_privacy(repo):
    empty_active_signals(repo)
    a = jload(repo, "data/active_signals.json")
    assert a["signals"] == []
    assert_active_signals_public_schema(a, repo)
    r = run(["scripts/privacy_check.py"], repo)
    assert r.returncode == 0, r.stdout + r.stderr


def test_privacy_guard_passes_on_repo():
    r = run(["scripts/privacy_check.py"], ROOT)
    assert r.returncode == 0, r.stdout + r.stderr


# ------------------------------------------------------------------ upsert + verdicts
def test_upsert_pass_writes_eval(repo):
    before_ids = signal_ids(repo)
    r = upsert(repo)
    assert r.returncode == 0, r.stderr
    a = jload(repo, "data/active_signals.json")
    assert "ENA_T1" not in before_ids
    assert len(a["signals"]) == len(before_ids) + 1
    s = signal_by_id(repo, "ENA_T1")
    assert s["rr"] == 1.8
    ev = s["pre_trade_eval"]
    assert ev["verdict"] == "pass"
    assert len(ev["similar_case_ids"]) == 3
    assert run(["scripts/privacy_check.py"], repo).returncode == 0


def test_upsert_update_same_id_no_duplicate(repo):
    before_ids = signal_ids(repo)
    assert upsert(repo).returncode == 0
    first = signal_by_id(repo, "ENA_T1")["detected_at_bj"]
    r = upsert(repo, "--stage", "retest_ready")
    assert r.returncode == 0 and "update" in r.stdout
    sigs = jload(repo, "data/active_signals.json")["signals"]
    ena = [s for s in sigs if s["signal_id"] == "ENA_T1"]
    assert len(ena) == 1 and ena[0]["stage"] == "retest_ready"
    assert ena[0]["detected_at_bj"] == first
    assert len(sigs) == len(before_ids) + 1


def test_verdict_red_core_cases_ignore_live_radar_aging(repo):
    """Regression: even if the live radar has aged weak_pattern_chase to green,
    pinning red in the temporary copy restores the documented red-core verdicts.
    """
    pin_rule_status(repo, "weak_pattern_chase", "green")
    aged = upsert(repo, "--defect-flags", "weak_pattern")
    assert aged.returncode == 0
    assert signal_by_id(repo, "ENA_T1")["pre_trade_eval"]["verdict"] == "pass"

    pin_rule_status(repo, "weak_pattern_chase", "red")
    pin_rule_status(repo, "counter_trend_cluster", "red")
    r = upsert(repo, "--signal-id", "ENA_T2", "--defect-flags", "weak_pattern")
    assert r.returncode == 0
    assert signal_by_id(repo, "ENA_T2")["pre_trade_eval"]["verdict"] == "half_size"
    r2 = upsert(repo, "--signal-id", "ENA_T3", "--defect-flags", "weak_pattern", "--market-regime", "counter_btc")
    assert r2.returncode == 0
    assert signal_by_id(repo, "ENA_T3")["pre_trade_eval"]["verdict"] == "skip"


def test_verdict_half_size_single_red(repo):
    pin_rule_status(repo, "weak_pattern_chase", "red")
    r = upsert(repo, "--defect-flags", "weak_pattern")
    assert r.returncode == 0
    ev = signal_by_id(repo, "ENA_T1")["pre_trade_eval"]
    assert ev["verdict"] == "half_size"
    assert "weak_pattern_chase" in ev["matched_rules"]


def test_verdict_half_size_counter_cluster(repo):
    base = ["upsert", "--signal-id", "ETC_T1", "--symbol", "ETCUSDT", "--tf", "15m", "--direction", "long",
            "--stage", "stage_first_entry_hint", "--entry", "20", "--stop", "19.5", "--tp1", "21.2",
            "--market-regime", "counter_btc", "--cluster-count", "5"]
    assert upsert(repo, base=base).returncode == 0
    ev = signal_by_id(repo, "ETC_T1")["pre_trade_eval"]
    assert ev["verdict"] == "half_size"
    assert ev["rr"] == 2.4
    assert {"counter_trend_cluster", "cluster_overexposure"} <= set(ev["matched_rules"])


def test_verdict_skip_two_core_red(repo):
    pin_rule_status(repo, "weak_pattern_chase", "red")
    pin_rule_status(repo, "counter_trend_cluster", "red")
    r = upsert(repo, "--defect-flags", "weak_pattern", "--market-regime", "counter_btc")
    assert r.returncode == 0
    assert signal_by_id(repo, "ENA_T1")["pre_trade_eval"]["verdict"] == "skip"


def test_verdict_skip_rr_below_one_long_mirror(repo):
    base = ["upsert", "--signal-id", "L_T1", "--symbol", "SOLUSDT", "--tf", "1H", "--direction", "long",
            "--stage", "retest_ready", "--entry", "100", "--stop", "95", "--tp1", "104"]
    assert upsert(repo, base=base).returncode == 0
    ev = signal_by_id(repo, "L_T1")["pre_trade_eval"]
    assert ev["rr"] == 0.8 and ev["verdict"] == "skip"


def test_verdict_skip_near_fib10(repo):
    assert upsert(repo, "--remaining-to-fib10-pct", "12").returncode == 0
    ev = signal_by_id(repo, "ENA_T1")["pre_trade_eval"]
    assert ev["verdict"] == "skip"
    assert any("空间近尽" in x for x in ev["reasons"])


def test_verdict_half_size_first_break_prep(repo):
    base = BASE_SHORT.copy()
    base[base.index("--stage") + 1] = "first_break_prep"
    assert upsert(repo, base=base).returncode == 0
    assert signal_by_id(repo, "ENA_T1")["pre_trade_eval"]["verdict"] == "half_size"


def test_steep_angle_auto_flag(repo):
    pin_rule_status(repo, "weak_pattern_chase", "red")
    assert upsert(repo, "--neckline-angle-deg", "-18").returncode == 0
    ev = signal_by_id(repo, "ENA_T1")["pre_trade_eval"]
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
    before_ids = signal_ids(repo)
    upsert(repo)
    ledger_before = _md5(os.path.join(repo, "data/review_ledger.json"))
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "tp1"], repo)
    assert r.returncode == 0
    remaining_ids = signal_ids(repo)
    assert "ENA_T1" not in remaining_ids
    assert remaining_ids == before_ids
    assert _md5(os.path.join(repo, "data/review_ledger.json")) == ledger_before


def test_close_last_signal_leaves_empty_list(repo):
    empty_active_signals(repo)
    upsert(repo)
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "tp1"], repo)
    assert r.returncode == 0
    assert jload(repo, "data/active_signals.json")["signals"] == []


def test_close_archive_flows_back_with_eval_and_is_idempotent(repo):
    before_ids = signal_ids(repo)
    upsert(repo, "--chart-path", "assets/charts/T01_01.jpg")
    orig = {c["case_id"]: c for c in jload(repo, "data/review_ledger.json")["cases"]}
    r = run([SYNC, "close", "--signal-id", "ENA_T1", "--outcome", "tp1", "--net-r", "2.0", "--archive"], repo)
    assert r.returncode == 0, r.stdout + r.stderr
    remaining_ids = signal_ids(repo)
    assert "ENA_T1" not in remaining_ids
    assert remaining_ids == before_ids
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
    pin_rule_status(repo, "weak_pattern_chase", "red")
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
