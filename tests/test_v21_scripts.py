"""Unit tests for hs-review-hub v2.1 scripts.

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
SCRIPTS = os.path.join(ROOT, "scripts")
sys.path.insert(0, SCRIPTS)


def _md5(p):
    return hashlib.md5(open(p, "rb").read()).hexdigest()


@pytest.fixture
def repo(tmp_path):
    dst = tmp_path / "hub"
    shutil.copytree(ROOT, dst, ignore=shutil.ignore_patterns(".git", "__pycache__", ".pytest_cache"))
    return str(dst)


def run(args, cwd=None):
    return subprocess.run([sys.executable] + args, cwd=cwd, capture_output=True, text=True)


# ---------------------------------------------------------------- push_review_case same-path fix
def _push_args(case_id, image):
    return ["scripts/push_review_case.py", "--case-id", case_id, "--category", "failure_lesson",
            "--source", "live_manual", "--symbol", "TESTUSDT", "--tf", "15m", "--side", "头肩顶做空",
            "--date", "2026-12-22", "--title", "同路径测试", "--summary", "测试摘要", "--image", image]


def test_same_path_image_is_not_cleared(repo):
    charts = os.path.join(repo, "assets", "charts")
    dest = os.path.join(charts, "TSAME_01.jpg")
    shutil.copy2(os.path.join(charts, "T01_01.jpg"), dest)
    before_md5, before_size = _md5(dest), os.path.getsize(dest)
    r = run(_push_args("TSAME", dest), cwd=repo)
    assert r.returncode == 0, r.stderr
    assert os.path.getsize(dest) == before_size > 1024
    assert _md5(dest) == before_md5
    ledger = json.load(open(os.path.join(repo, "data", "review_ledger.json"), encoding="utf-8"))
    case = next(c for c in ledger["cases"] if c["case_id"] == "TSAME")
    assert case["images"] == ["assets/charts/TSAME_01.jpg"]


def test_same_path_relative_reference_is_not_cleared(repo):
    charts = os.path.join(repo, "assets", "charts")
    dest = os.path.join(charts, "TREL_01.jpg")
    shutil.copy2(os.path.join(charts, "T02_01.jpg"), dest)
    before = _md5(dest)
    r = run(_push_args("TREL", "assets/charts/TREL_01.jpg"), cwd=repo)
    assert r.returncode == 0, r.stderr
    assert _md5(dest) == before
    ledger = json.load(open(os.path.join(repo, "data", "review_ledger.json"), encoding="utf-8"))
    case = next(c for c in ledger["cases"] if c["case_id"] == "TREL")
    assert case["images"] == ["assets/charts/TREL_01.jpg"]


def test_different_source_image_still_processed(repo):
    src = os.path.join(repo, "assets", "charts", "T03_01.jpg")
    r = run(_push_args("TDIFF", src), cwd=repo)
    assert r.returncode == 0, r.stderr
    out = os.path.join(repo, "assets", "charts", "TDIFF_01.jpg")
    assert os.path.isfile(out) and os.path.getsize(out) > 1024
    assert os.path.getsize(src) > 1024


# ---------------------------------------------------------------- archive_live_close
BASE = ["scripts/archive_live_close.py", "--symbol", "ENAUSDT", "--tf", "15m", "--direction", "short",
        "--date", "2026-12-22", "--entry", "0.12284", "--exit", "0.11751", "--net-r", "1.35", "--return-pct", "4.3"]
ALL_YES = ["--sl-inside-liq-125x", "yes", "--cancel-pending-on-fib10", "yes", "--tp1-move-be", "yes", "--zero-orphan-orders", "yes"]


def _snapshot(repo):
    return {f: _md5(os.path.join(repo, "data", f)) for f in os.listdir(os.path.join(repo, "data"))}


def test_archive_dry_run_writes_nothing_and_is_clean(repo):
    before = _snapshot(repo)
    r = run(BASE + ALL_YES + ["--dry-run", "--repo-root", repo], cwd=repo)
    assert r.returncode == 0, r.stderr
    assert "[DRY-RUN]" in r.stdout
    assert '"r_multiple": "+1.35R"' in r.stdout
    assert '"return_pct": "+4.30%"' in r.stdout
    assert '"category": "good_practice"' in r.stdout
    assert _snapshot(repo) == before


def test_archive_red_line_failures_tag_errors(repo):
    args = BASE + ["--sl-inside-liq-125x", "no", "--cancel-pending-on-fib10", "yes", "--tp1-move-be", "no",
                   "--zero-orphan-orders", "no", "--dry-run", "--repo-root", repo]
    r = run(args, cwd=repo)
    assert r.returncode == 0, r.stderr
    payload = json.loads(r.stdout[r.stdout.index("{"):r.stdout.rindex("}") + 1])
    assert payload["error_tags"] == ["no_native_sl_liq_risk", "missed_be_lock", "residual_orders"]
    assert payload["execution_red_lines"]["sl_inside_liq_125x"] is False
    assert payload["category"] == "good_imperfect"  # 盈利但执行有缺项
    assert "🟥缺项" in payload["absorbed"]


def test_archive_loss_is_failure_lesson(repo):
    args = BASE[:-4] + ["--net-r", "-1.0", "--return-pct", "-3.1"] + ALL_YES + ["--dry-run", "--repo-root", repo]
    r = run(args, cwd=repo)
    assert r.returncode == 0, r.stderr
    assert '"category": "failure_lesson"' in r.stdout
    assert '"r_multiple": "-1.00R"' in r.stdout


@pytest.mark.parametrize("bad", [
    "亏损 12.5 USDT", "亏 8U 出局", "持仓 1,200 张", "UID: 123456789", "订单号 223344556677",
    "余额 286.60", "联系 123@example.com", "api_key=abcd",
])
def test_archive_rejects_private_info(repo, bad):
    before = _snapshot(repo)
    r = run(BASE + ALL_YES + ["--summary", bad, "--dry-run", "--repo-root", repo], cwd=repo)
    assert r.returncode == 2, (bad, r.stdout, r.stderr)
    assert "[REJECT]" in r.stderr
    assert _snapshot(repo) == before


def test_archive_real_write_in_repo_copy(repo):
    r = run(BASE + ["--sl-inside-liq-125x", "yes", "--cancel-pending-on-fib10", "yes", "--tp1-move-be", "no",
                    "--zero-orphan-orders", "yes"], cwd=repo)
    assert r.returncode == 0, r.stderr + r.stdout
    ledger = json.load(open(os.path.join(repo, "data", "review_ledger.json"), encoding="utf-8"))
    case = next(c for c in ledger["cases"] if c.get("archive_source") == "binance_custody_close")
    assert case["ledger_type"] == "live_manual"
    assert case["r_multiple"] == "+1.35R"
    assert case["return_pct"] == "+4.30%"
    assert case["error_tags"] == ["missed_be_lock"]
    # 账本会随自动入库增长，按「原有数量 + 1」校验，不写死总数
    base_n = len(json.load(open(os.path.join(ROOT, "data", "review_ledger.json"), encoding="utf-8"))["cases"])
    assert len(ledger["cases"]) == base_n + 1
    rules = json.load(open(os.path.join(repo, "data", "lesson_rules.json"), encoding="utf-8"))
    assert rules["total_cases"] == base_n + 1
    # idempotent second run
    r2 = run(BASE + ALL_YES, cwd=repo)
    assert "[SKIP]" in r2.stdout
    ledger2 = json.load(open(os.path.join(repo, "data", "review_ledger.json"), encoding="utf-8"))
    assert len(ledger2["cases"]) == base_n + 1
    chk = run(["scripts/privacy_check.py", "--root", repo], cwd=repo)
    assert chk.returncode == 0, chk.stdout


# ---------------------------------------------------------------- privacy_check
def test_privacy_check_passes_on_repo(repo):
    r = run(["scripts/privacy_check.py", "--root", repo, "--json"], cwd=repo)
    assert r.returncode == 0, r.stdout
    info = json.loads(r.stdout)
    assert info["ok"] is True
    assert info["info"]["cases"] >= 48
    assert info["info"]["image_refs"] >= 69


def _mutate_case(repo, **fields):
    p = os.path.join(repo, "data", "review_ledger.json")
    d = json.load(open(p, encoding="utf-8"))
    d["cases"][0].update(fields)
    json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)


@pytest.mark.parametrize("text", [
    "本次亏损 23.4 USDT", "浮亏 -12U", "账户余额 286.60", "持仓 3,500 张", "UID: 998877",
    "订单号: 123456789012", "mail me at someone@example.com", "路径 /Users/someone/Documents/x.png",
])
def test_privacy_check_detects_leaks(repo, text):
    _mutate_case(repo, summary=text)
    r = run(["scripts/privacy_check.py", "--root", repo], cwd=repo)
    assert r.returncode == 1, (text, r.stdout)
    assert "[LEAK]" in r.stdout


def test_privacy_check_allows_legitimate_wording(repo):
    _mutate_case(repo, summary="补入 3 张同案例截图；持仓张数与盈亏金额已遮罩脱敏；保证金率 298.66%；净 +2.0R")
    r = run(["scripts/privacy_check.py", "--root", repo], cwd=repo)
    assert r.returncode == 0, r.stdout


def test_privacy_check_detects_missing_image(repo):
    p = os.path.join(repo, "data", "review_ledger.json")
    d = json.load(open(p, encoding="utf-8"))
    img = d["cases"][0]["images"][0]
    os.remove(os.path.join(repo, img))
    r = run(["scripts/privacy_check.py", "--root", repo], cwd=repo)
    assert r.returncode == 1
    assert "引用图片不存在" in r.stdout


def test_privacy_check_detects_cleared_image(repo):
    p = os.path.join(repo, "data", "review_ledger.json")
    d = json.load(open(p, encoding="utf-8"))
    img = d["cases"][0]["images"][0]
    open(os.path.join(repo, img), "wb").close()
    r = run(["scripts/privacy_check.py", "--root", repo], cwd=repo)
    assert r.returncode == 1
    assert "被清空" in r.stdout


def test_privacy_check_detects_forbidden_key(repo):
    _mutate_case(repo, balance=100)
    r = run(["scripts/privacy_check.py", "--root", repo], cwd=repo)
    assert r.returncode == 1
    assert "禁止的隐私字段名" in r.stdout
