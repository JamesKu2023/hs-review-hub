#!/usr/bin/env python3
"""
archive_live_close.py — 币安托管实盘「平仓双清核零」后的脱敏结单归档 CLI（v2.1）

用途：币安小额实盘托管新仓全平、普通单与条件单双清核零之后调用，把该笔结单以
**只含 R 倍数与百分比** 的脱敏口径写入 data/review_ledger.json，并按
scripts/push_review_case.py 同一口径重算 data/lesson_rules.json（红/黄/绿雷达）
与 data/periodic_summaries.json 的更新时间。

隐私铁律：只接受 币种 / 周期 / 方向 / 入场价 / 出场价 / 净 R / 收益率% / 4 项执行红线布尔值
与可选脱敏图；任何绝对金额、余额、保证金、持仓张数、UID、订单号、邮箱、密钥、本机路径
一律拒绝（退出码 2），绝不写入公开库。

4 项执行红线（缺项即打红牌 error_tags）：
  sl_inside_liq_125x      入场即挂强平内侧原生 STOP_MARKET 且强平缓冲 >= 1.25×  -> 缺项 no_native_sl_liq_risk
  cancel_pending_on_fib10 触 fib 1.0 / 超时效 / 破右肩时已撤未成交回踩加仓单      -> 缺项 residual_orders
  tp1_move_be             TP1(50%) 成交后余仓止损已无空窗推至含费保本            -> 缺项 missed_be_lock
  zero_orphan_orders      全平归零后普通单与条件单已双清核零                    -> 缺项 residual_orders

示例：
  python3 scripts/archive_live_close.py --symbol ENAUSDT --tf 15m --direction short \
      --date 2026-12-22 --entry 0.12284 --exit 0.11751 --net-r 1.35 --return-pct 4.3 \
      --sl-inside-liq-125x yes --cancel-pending-on-fib10 yes --tp1-move-be yes \
      --zero-orphan-orders yes --dry-run
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)
import push_review_case as prc  # noqa: E402  同口径入库 / 重算雷达

BJ = datetime.timezone(datetime.timedelta(hours=8))

RED_LINES = {
    "sl_inside_liq_125x": ("强平内侧原生止损且缓冲>=1.25×", "no_native_sl_liq_risk"),
    "cancel_pending_on_fib10": ("触fib 1.0撤未成交加仓挂单", "residual_orders"),
    "tp1_move_be": ("TP1成交后无空窗推含费保本", "missed_be_lock"),
    "zero_orphan_orders": ("全平归零后普通单与条件单双清核零", "residual_orders"),
}

# 隐私拦截：命中任一条即拒绝归档
PRIVACY_PATTERNS = [
    ("绝对金额(USDT/U)", re.compile(r"[+-]?\d+(?:[.,]\d+)?\s*(?:USDT|USD|U)(?![A-Za-z])")),
    ("余额/保证金/权益金额", re.compile(r"(余额|保证金余额|账户权益|权益|钱包余额|可用)\s*[:：=]?\s*[+-]?\d")),
    ("持仓张数/数量", re.compile(r"(?<![\d.])\d[\d,]*(?:\.\d+)?\s*(张(?!图|截图|同一|同案例|复盘)|contracts?\b|个币)", re.I)),
    ("UID", re.compile(r"\bUID\b\s*[:：=#]?\s*\d+", re.I)),
    ("订单号", re.compile(r"(订单号|委托号|order[_\s-]?id|algoId|clientOrderId)\s*[:：=#]?\s*\w+", re.I)),
    ("邮箱", re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")),
    ("密钥/Token", re.compile(r"(api[_\s-]?key|api[_\s-]?secret|secret|token|ghp_[A-Za-z0-9]{10,}|Bearer\s+\S+)", re.I)),
    ("本机路径", re.compile(r"(/Users/|/home/[^\s/]+/|[A-Z]:\\\\)")),
    ("长数字串(疑似单号/UID)", re.compile(r"(?<![\d.])\d{9,}(?![\d.])")),
]


def privacy_violations(text: str) -> list:
    hits = []
    for label, pat in PRIVACY_PATTERNS:
        m = pat.search(text or "")
        if m:
            hits.append(f"{label}: «{m.group(0)}»")
    return hits


def parse_bool(v: str) -> bool:
    s = str(v).strip().lower()
    if s in ("1", "y", "yes", "true", "t", "ok", "pass", "是", "通过"):
        return True
    if s in ("0", "n", "no", "false", "f", "fail", "否", "未通过", "缺"):
        return False
    raise argparse.ArgumentTypeError(f"无法识别的布尔值: {v}（用 yes/no）")


def fmt_r(x: float) -> str:
    return f"{x:+.2f}R".replace("+-", "-")


def build_record(a, checks: dict) -> dict:
    failed = [k for k, ok in checks.items() if not ok]
    tags = []
    for k in failed:
        t = RED_LINES[k][1]
        if t not in tags:
            tags.append(t)
    for t in [x.strip() for x in (a.error_tags or "").split(",") if x.strip()]:
        if t not in tags:
            tags.append(t)

    net_r = a.net_r
    if net_r < 0:
        category = "failure_lesson"
    elif failed:
        category = "good_imperfect"
    else:
        category = "good_practice"

    side = {"short": "头肩顶做空", "long": "倒头肩做多"}[a.direction]
    checklist = []
    for k, (label, tag) in RED_LINES.items():
        checklist.append(f"{'✅' if checks[k] else '🟥缺项'} {label}")
    red_note = ("执行红线全部通过（4/4）" if not failed
                else "执行红牌：" + "、".join(RED_LINES[k][0] for k in failed))

    pct = f"{a.return_pct:+.2f}%" if a.return_pct is not None else "未记录"
    title = a.title or f"{a.tf}{side} · {a.symbol} · 币安托管结单 {fmt_r(net_r)}"
    summary = a.summary or (
        f"币安托管实盘结单归档：入场 {prc_fmt(a.entry)}，出场 {prc_fmt(a.exit)}，"
        f"净 {fmt_r(net_r)}，收益率 {pct}。{red_note}。"
    )
    absorbed = a.absorbed or (
        "执行复盘：" + "；".join(checklist) + "。"
        + ("继续按「TP1/TP2 两步移损 + 20% 底仓 2.0H 固定 TP3 双轨」执行。" if not failed
           else "下一笔开仓前须逐项核对缺项红线。")
    )
    reached_tp1 = a.reached_tp1
    sva = {
        "entry": f"入场 {prc_fmt(a.entry)}（币安托管）",
        "sizing": "按周期四档累计总可亏上限核算（仅记 R 与 %，金额/张数不入库）",
        "sl_move": ("✅ " if checks["sl_inside_liq_125x"] else "🟥 ") + RED_LINES["sl_inside_liq_125x"][0]
                   + "；" + ("✅ " if checks["tp1_move_be"] else ("🟥 " if reached_tp1 != "no" else "— "))
                   + RED_LINES["tp1_move_be"][0],
        "tp_split": f"50% / 30% / 20% 三段止盈；出场 {prc_fmt(a.exit)}，净 {fmt_r(net_r)}，收益率 {pct}",
        "cleanup": ("✅ " if checks["cancel_pending_on_fib10"] else "🟥 ") + RED_LINES["cancel_pending_on_fib10"][0]
                   + "；" + ("✅ " if checks["zero_orphan_orders"] else "🟥 ") + RED_LINES["zero_orphan_orders"][0],
    }
    return {
        "category": category,
        "side": side,
        "title": title,
        "summary": summary,
        "absorbed": absorbed,
        "r_multiple": fmt_r(net_r),
        "error_tags": tags,
        "failed_red_lines": failed,
        "checklist": checklist,
        "script_vs_actual": sva,
        "return_pct": pct,
    }


def prc_fmt(v: float) -> str:
    s = f"{v:.8f}".rstrip("0").rstrip(".")
    return s if s else "0"


def main(argv=None):
    p = argparse.ArgumentParser(description="Archive a Binance custodial live close into hs-review-hub (desensitized)")
    p.add_argument("--symbol", required=True)
    p.add_argument("--tf", required=True, choices=["15m", "1H", "4H"])
    p.add_argument("--direction", required=True, choices=["short", "long"])
    p.add_argument("--date", default=datetime.datetime.now(BJ).date().isoformat(), help="平仓日 YYYY-MM-DD（北京时间）")
    p.add_argument("--entry", required=True, type=float)
    p.add_argument("--exit", required=True, type=float)
    p.add_argument("--net-r", required=True, type=float, help="净 R 倍数（含费）")
    p.add_argument("--return-pct", type=float, default=None, help="收益率 %%（相对该笔风险或保证金，按团队口径）")
    p.add_argument("--sl-inside-liq-125x", required=True, type=parse_bool)
    p.add_argument("--cancel-pending-on-fib10", required=True, type=parse_bool)
    p.add_argument("--tp1-move-be", required=True, type=parse_bool)
    p.add_argument("--zero-orphan-orders", required=True, type=parse_bool)
    p.add_argument("--reached-tp1", choices=["yes", "no"], default=None, help="可选：是否曾到 TP1（未到则 TP1 移保本项仅记录）")
    p.add_argument("--error-tags", default="", help="可选：额外标准错因标签，逗号分隔")
    p.add_argument("--cluster-id", default=None)
    p.add_argument("--case-id", default=None)
    p.add_argument("--title", default=None)
    p.add_argument("--summary", default=None)
    p.add_argument("--absorbed", default=None)
    p.add_argument("--image", action="append", default=[], help="可选：已脱敏图路径，可重复")
    p.add_argument("--dry-run", action="store_true", help="只打印将写入的脱敏记录，不改任何文件")
    p.add_argument("--push", action="store_true", help="写入后 git commit & push（dry-run 时忽略）")
    p.add_argument("--repo-root", default=None, help="可选：指定 hs-review-hub 根目录（测试用）")
    a = p.parse_args(argv)

    if a.repo_root:
        root = os.path.abspath(a.repo_root)
        prc.REPO_ROOT = root
        prc.LEDGER_PATH = os.path.join(root, "data", "review_ledger.json")
        prc.RULES_PATH = os.path.join(root, "data", "lesson_rules.json")
        prc.PERIODIC_PATH = os.path.join(root, "data", "periodic_summaries.json")
        prc.CHARTS_DIR = os.path.join(root, "assets", "charts")

    # 1) 隐私拦截：所有自由文本与币种字段
    for field in ("symbol", "title", "summary", "absorbed", "cluster_id", "case_id", "error_tags"):
        v = getattr(a, field)
        if v:
            bad = privacy_violations(str(v))
            if bad:
                print(f"[REJECT] --{field.replace('_', '-')} 含隐私信息，拒绝归档：" + "；".join(bad), file=sys.stderr)
                return 2
    if a.entry <= 0 or a.exit <= 0:
        print("[REJECT] 入场/出场价必须为正数", file=sys.stderr)
        return 2
    try:
        datetime.date.fromisoformat(a.date)
    except ValueError:
        print("[REJECT] --date 须为 YYYY-MM-DD", file=sys.stderr)
        return 2

    checks = {k: getattr(a, k) for k in RED_LINES}
    rec = build_record(a, checks)

    # 2) 生成内容再过一遍隐私门
    blob = json.dumps(rec, ensure_ascii=False)
    bad = privacy_violations(blob)
    if bad:
        print("[REJECT] 生成记录含隐私信息，拒绝归档：" + "；".join(bad), file=sys.stderr)
        return 2

    with open(prc.RULES_PATH, encoding="utf-8") as f:
        rules_obj = json.load(f)
    valid_tags = {r["tag"] for r in rules_obj["rules"]}
    unknown = [t for t in rec["error_tags"] if t not in valid_tags]
    if unknown:
        print(f"[REJECT] 未知 error_tags: {unknown}. 合法: {sorted(valid_tags)}", file=sys.stderr)
        return 2

    with open(prc.LEDGER_PATH, encoding="utf-8") as f:
        ledger_obj = json.load(f)
    cases = ledger_obj["cases"]
    dt = datetime.date.fromisoformat(a.date)
    case_id = a.case_id or f"L{dt.strftime('%m%d')}_{a.symbol.replace('-', '')}_{a.tf}"
    dup = any(c["case_id"] == case_id for c in cases)

    preview = {
        "case_id": case_id,
        "category": rec["category"],
        "ledger_type": "live_manual",
        "symbol": a.symbol,
        "tf": a.tf,
        "side": rec["side"],
        "date": a.date,
        "title": rec["title"],
        "summary": rec["summary"],
        "absorbed": rec["absorbed"],
        "r_multiple": rec["r_multiple"],
        "return_pct": rec["return_pct"],
        "cluster_id": a.cluster_id,
        "error_tags": rec["error_tags"],
        "execution_red_lines": {k: checks[k] for k in RED_LINES},
        "images": list(a.image),
        "script_vs_actual": rec["script_vs_actual"],
    }

    if a.dry_run:
        print("[DRY-RUN] 不会写入任何文件。将归档的脱敏记录：")
        print(json.dumps(preview, ensure_ascii=False, indent=2))
        if dup:
            print(f"[DRY-RUN] 注意：case_id {case_id} 已存在，正式运行时会跳过（幂等）。")
        return 0
    if dup:
        print(f"[SKIP] Case {case_id} already exists in review_ledger.json（幂等，不重复入库）")
        return 0

    cmd = [
        sys.executable, os.path.join(SCRIPT_DIR, "push_review_case.py"),
        "--case-id", case_id,
        "--category", rec["category"],
        "--source", "live_manual",
        "--symbol", a.symbol,
        "--tf", a.tf,
        "--side", rec["side"],
        "--date", a.date,
        "--title", rec["title"],
        "--summary", rec["summary"],
        "--absorbed", rec["absorbed"],
        "--r-multiple", rec["r_multiple"],
        "--error-tags", ",".join(rec["error_tags"]),
    ]
    if a.cluster_id:
        cmd += ["--cluster-id", a.cluster_id]
    for img in a.image:
        cmd += ["--image", img]
    env = dict(os.environ)
    # push_review_case 以自身文件位置定位仓库；--repo-root 仅测试时通过复制脚本目录支持
    if a.repo_root and os.path.abspath(a.repo_root) != os.path.dirname(SCRIPT_DIR):
        print("[REJECT] --repo-root 仅支持 --dry-run；正式写入请在目标仓库内运行本脚本。", file=sys.stderr)
        return 2
    r = subprocess.run(cmd, env=env)
    if r.returncode != 0:
        return r.returncode

    # 3) 回填收益率与 5 行对照（push_review_case 默认占位）
    with open(prc.LEDGER_PATH, encoding="utf-8") as f:
        ledger_obj = json.load(f)
    for c in ledger_obj["cases"]:
        if c["case_id"] == case_id:
            c["return_pct"] = rec["return_pct"]
            c["execution_red_lines"] = {k: checks[k] for k in RED_LINES}
            c["script_vs_actual"] = rec["script_vs_actual"]
            c["archive_source"] = "binance_custody_close"
    with open(prc.LEDGER_PATH, "w", encoding="utf-8") as f:
        json.dump(ledger_obj, f, ensure_ascii=False, indent=2)
    print(f"[OK] Archived live close {case_id}: {rec['r_multiple']} / {rec['return_pct']} · "
          f"红线缺项 {len(rec['failed_red_lines'])} · tags={rec['error_tags']}")

    if a.push:
        subprocess.run(["git", "add", "data/", "assets/charts/"], cwd=prc.REPO_ROOT, check=True)
        subprocess.run(["git", "commit", "-m", f"review: archive live close {case_id} {a.symbol}"], cwd=prc.REPO_ROOT, check=True)
        subprocess.run(["git", "push", "origin", "main"], cwd=prc.REPO_ROOT, check=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
