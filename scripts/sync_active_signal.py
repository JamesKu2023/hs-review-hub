#!/usr/bin/env python3
"""
sync_active_signal.py — hs-review-hub v2.2 「新机会上墙 → 开仓前历史教训评估 → 终态回流样本」同步 CLI

data/active_signals.json（Schema v2.2）保存当前活跃、已过门、待开仓前评估的机会。
本脚本供 hs-scanner / 信号推送例程直接对接：

  upsert  按 signal_id 写入或更新一条活跃机会，自动按统一规则计算 pre_trade_eval
          （verdict = pass / half_size / skip，matched_rules，reasons，similar_case_ids），
          写入前自动做隐私扫描与 Schema 校验。
  close   机会走到终态（tp1 / stop_loss / horizon_expired / broken_rs / missed_reached_fib10）时
          自动从 active_signals.json 摘牌；加 --archive 时按 push_review_case.py 同口径把该机会
          连同开仓前 pre_trade_eval 归档进 data/review_ledger.json（幂等去重，重算雷达与周月报时间）。

  --dry-run  只打印结果，不写任何文件。

评估规则（与前端 app.js 的 v2.2 评估引擎完全一致，多空镜像）：
  skip（建议放弃）：盈亏比 < 1.0；或距 fib 1.0 剩余空间 < 20%；或命中 >= 2 条红灯核心结构缺陷
                    （弱形 / 颈线明显斜 / 下跌反弹伪头肩 / 逆大盘 / 偏离颈线追单 中对应雷达当前为红灯者）。
  half_size（减半慎试）：命中 1 条红灯；或逆大盘且同批 >= 2；或同批 >= 3；或命中黄灯；或准备阶段未确认。
  pass（标准放行）：以上皆无且盈亏比 >= 1.0。
  只作开仓前参考，不替代任何冻结硬门。

示例：
  python3 scripts/sync_active_signal.py upsert --signal-id ENAUSDT_15m_short_20261222T1500 \
      --symbol ENAUSDT --exchange binance --tf 15m --direction short --stage stage_first_entry_hint \
      --entry 0.12284 --stop 0.12580 --tp1 0.11751 --market-regime with_btc --cluster-count 1 \
      --remaining-to-fib10-pct 62 --dry-run
  python3 scripts/sync_active_signal.py close --signal-id ENAUSDT_15m_short_20261222T1500 \
      --outcome tp1 --net-r 2.0 --archive --dry-run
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
import privacy_check as pc  # noqa: E402

BJ = datetime.timezone(datetime.timedelta(hours=8))

STAGES = ("first_break_prep", "stage_first_entry_hint", "retest_ready")
OUTCOMES = ("tp1", "stop_loss", "horizon_expired", "broken_rs", "missed_reached_fib10")
REGIMES = ("with_btc", "counter_btc", "neutral")
DEFECT_FLAGS = ("steep_neckline", "downtrend_bounce", "weak_pattern", "low_liquidity",
                "fake_volume", "chasing_away", "near_fib10")
TFS = ("15m", "1H", "4H")

# 结构风险 -> 雷达标准错因标签 + 中文名 + 是否核心结构缺陷
RISK_MAP = {
    "weak_pattern": ("weak_pattern_chase", "弱形", True),
    "steep_neckline": ("weak_pattern_chase", "颈线明显斜", True),
    "downtrend_bounce": ("weak_pattern_chase", "下跌反弹伪头肩", True),
    "low_liquidity": ("fake_volume_break", "低成交量小币", False),
    "fake_volume": ("fake_volume_break", "无量突破", False),
    "chasing_away": ("tail_wave_chase", "偏离颈线追单", True),
}
VERDICT_LABEL = {"pass": "标准放行", "half_size": "减半慎试", "skip": "建议放弃"}


def now_bj_iso():
    return datetime.datetime.now(BJ).replace(microsecond=0).isoformat()


def now_bj_label():
    return datetime.datetime.now(BJ).strftime("%Y-%m-%d %H:%M (UTC+8)")


def load(path, default=None):
    if not os.path.isfile(path):
        return default
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def dump_atomic(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def calc_rr(direction, entry, stop, tp1):
    if not (entry and stop and tp1) or entry <= 0 or stop <= 0 or tp1 <= 0:
        return None
    if direction == "short":
        risk, reward = stop - entry, entry - tp1
    else:
        risk, reward = entry - stop, tp1 - entry
    if risk <= 0 or reward <= 0:
        return None
    return round(reward / risk, 2)


def side_label(direction):
    return "头肩顶做空" if direction == "short" else "倒头肩做多"


def case_dir(side):
    s = str(side or "")
    if "做空" in s:
        return "short"
    if "做多" in s:
        return "long"
    return ""


def similar_cases(sig, cases, matched_tags, limit=3):
    """同方向优先；同错因/缺陷、同周期、同币种加权。稳定排序。"""
    base_sym = re.sub(r"[^A-Z0-9]", "", str(sig.get("symbol", "")).upper()).replace("SWAP", "")
    scored = []
    for idx, c in enumerate(cases):
        score = 0
        if case_dir(c.get("side")) == sig.get("direction"):
            score += 3
        tags = set(c.get("error_tags") or [])
        score += 2 * len(tags & set(matched_tags))
        if sig.get("tf") and sig["tf"] in str(c.get("tf", "")):
            score += 1
        if base_sym and base_sym[:4] and base_sym[:4] in re.sub(r"[^A-Z0-9]", "", str(c.get("symbol", "")).upper()):
            score += 1
        if not matched_tags and not tags and c.get("category") == "good_practice":
            score += 1  # 无踩雷时优先对照干净的成功样本
        scored.append((-score, idx, c.get("case_id")))
    scored.sort()
    return [cid for neg, _, cid in scored[:limit] if -neg > 0]


def evaluate(sig, rules_obj, ledger_obj):
    rules = {r["tag"]: r for r in rules_obj.get("rules", [])}
    cases = (ledger_obj or {}).get("cases", [])
    reasons, matched, core_red = [], [], 0

    def add_rule(tag):
        if tag in rules and tag not in matched:
            matched.append(tag)

    rr = sig.get("rr")
    if rr is None:
        rr = calc_rr(sig.get("direction"), sig.get("entry_price"), sig.get("stop_loss"), sig.get("tp1"))
    flags = list(sig.get("defect_flags") or [])
    angle = sig.get("neckline_angle_deg")
    if isinstance(angle, (int, float)) and abs(angle) >= 15 and "steep_neckline" not in flags:
        flags.append("steep_neckline")
    remaining = sig.get("remaining_to_fib10_pct")
    if isinstance(remaining, (int, float)) and remaining < 20 and "near_fib10" not in flags:
        flags.append("near_fib10")

    skip, half = False, False
    if rr is None:
        reasons.append("盈亏比无法计算（缺入场/止损/TP1 或方向不符），按不放行处理")
        half = True
    elif rr < 1.0:
        reasons.append(f"盈亏比 {rr:.2f} < 1.0，低于硬门")
        skip = True
    if "near_fib10" in flags:
        txt = f"距 fib 1.0 剩余空间 {remaining:g}%" if isinstance(remaining, (int, float)) else "距 fib 1.0 空间近尽"
        reasons.append(txt + " < 20%，空间近尽，已兑现放弃")
        skip = True

    seen_core = set()
    for f in DEFECT_FLAGS:
        if f not in flags or f not in RISK_MAP:
            continue
        tag, label, core = RISK_MAP[f]
        r = rules.get(tag, {})
        st = r.get("status", "green")
        add_rule(tag)
        light = {"red": "红灯", "yellow": "黄灯", "green": "绿灯"}.get(st, st)
        reasons.append(f"{label} → #{r.get('name', tag)}（{light}，历史 {r.get('count', 0)} 次）")
        if st == "red" and core:
            if f not in seen_core:
                seen_core.add(f)
                core_red += 1
        elif st == "red":
            half = True
        elif st == "yellow":
            half = True

    regime = sig.get("market_regime", "neutral")
    cluster = sig.get("cluster_count") or 1
    if regime == "counter_btc":
        add_rule("counter_trend_cluster")
        st = rules.get("counter_trend_cluster", {}).get("status", "red")
        reasons.append(f"逆大盘（逆 BTC/ETH）→ #逆大盘同源扎堆（历史 {rules.get('counter_trend_cluster', {}).get('count', 0)} 次）")
        if st == "red":
            core_red += 1
        else:
            half = True
    if cluster >= 2:
        add_rule("cluster_overexposure")
        reasons.append(f"同向同批 {cluster} 笔 → #同源批簇/跨所叠加，全组最多选 1 笔")
        if cluster >= 3 or regime == "counter_btc":
            half = True
    if sig.get("stage") == "first_break_prep":
        reasons.append("15m 首破预备：尚未满有效突破确认根数，仅预备观察")
        half = True

    if core_red >= 2:
        reasons.append(f"命中 {core_red} 条红灯核心结构缺陷")
        skip = True
    elif core_red == 1:
        half = True

    verdict = "skip" if skip else ("half_size" if half else "pass")
    if verdict == "pass":
        reasons.append(f"无红/黄灯踩雷，盈亏比 {rr:.2f} ≥ 1.0")
    return {
        "verdict": verdict,
        "verdict_label": VERDICT_LABEL[verdict],
        "rr": rr,
        "matched_rules": matched,
        "reasons": reasons,
        "similar_case_ids": similar_cases(sig, cases, matched),
        "evaluated_at_bj": now_bj_iso(),
        "engine": "v2.2",
    }


def privacy_problems(obj):
    findings = []
    pc.scan_json(obj, "active_signals", findings)
    return findings


def validate_signal(sig, root):
    errs = []
    if not re.match(r"^[A-Za-z0-9_.:\-]{3,120}$", str(sig.get("signal_id", ""))):
        errs.append("signal_id 非法（仅字母数字 _ . : -，3–120 位）")
    if not re.match(r"^[A-Z0-9\-/ ]{2,40}$", str(sig.get("symbol", ""))):
        errs.append("symbol 非法")
    if sig.get("tf") not in TFS:
        errs.append(f"tf 须为 {TFS}")
    if sig.get("direction") not in ("short", "long"):
        errs.append("direction 须为 short / long")
    if sig.get("stage") not in STAGES:
        errs.append(f"stage 须为 {STAGES}")
    if sig.get("market_regime") not in REGIMES:
        errs.append(f"market_regime 须为 {REGIMES}")
    for f in sig.get("defect_flags") or []:
        if f not in DEFECT_FLAGS:
            errs.append(f"未知 defect_flag {f}（合法：{DEFECT_FLAGS}）")
    for k in ("entry_price", "stop_loss"):
        v = sig.get(k)
        if not isinstance(v, (int, float)) or v <= 0:
            errs.append(f"{k} 须为正数")
    cp = sig.get("chart_path")
    if cp:
        if not cp.startswith("assets/charts/") or ".." in cp:
            errs.append("chart_path 须为仓库内 assets/charts/ 相对路径")
        elif not os.path.isfile(os.path.join(root, cp)):
            errs.append(f"chart_path 不存在：{cp}")
    return errs


def paths(root):
    d = os.path.join(root, "data")
    return {
        "active": os.path.join(d, "active_signals.json"),
        "ledger": os.path.join(d, "review_ledger.json"),
        "rules": os.path.join(d, "lesson_rules.json"),
        "periodic": os.path.join(d, "periodic_summaries.json"),
    }


def load_active(p):
    obj = load(p["active"])
    if not isinstance(obj, dict):
        obj = {"schema_version": "2.2", "updated_at_bj": now_bj_iso(), "signals": []}
    obj.setdefault("signals", [])
    return obj


def cmd_upsert(a, root):
    p = paths(root)
    defects = [x.strip() for x in (a.defect_flags or "").split(",") if x.strip()]
    sig = {
        "signal_id": a.signal_id,
        "symbol": a.symbol,
        "exchange": a.exchange,
        "tf": a.tf,
        "direction": a.direction,
        "stage": a.stage,
        "entry_price": a.entry,
        "stop_loss": a.stop,
        "tp1": a.tp1,
        "rr": a.rr,
        "neckline_angle_deg": a.neckline_angle_deg,
        "market_regime": a.market_regime,
        "cluster_count": a.cluster_count,
        "remaining_to_fib10_pct": a.remaining_to_fib10_pct,
        "defect_flags": defects,
        "chart_path": a.chart_path or None,
        "detected_at_bj": a.detected_at_bj or now_bj_iso(),
    }
    if sig["rr"] is None:
        sig["rr"] = calc_rr(a.direction, a.entry, a.stop, a.tp1)
    errs = validate_signal(sig, root)
    bad = privacy_problems(sig)
    if errs or bad:
        for e in errs:
            print(f"[REJECT] {e}", file=sys.stderr)
        for b in bad:
            print(f"[REJECT] 隐私：{b['rule']} -> {b['match']}", file=sys.stderr)
        return 2
    rules_obj = load(p["rules"], {})
    ledger_obj = load(p["ledger"], {})
    sig["pre_trade_eval"] = evaluate(sig, rules_obj, ledger_obj)
    active = load_active(p)
    idx = next((i for i, s in enumerate(active["signals"]) if s.get("signal_id") == sig["signal_id"]), None)
    action = "update" if idx is not None else "insert"
    if idx is not None:
        if not a.detected_at_bj and active["signals"][idx].get("detected_at_bj"):
            sig["detected_at_bj"] = active["signals"][idx]["detected_at_bj"]
        active["signals"][idx] = sig
    else:
        active["signals"].append(sig)
    active["schema_version"] = "2.2"
    active["updated_at_bj"] = now_bj_iso()
    bad = privacy_problems(active)
    if bad:
        print("[REJECT] active_signals.json 隐私扫描未通过", file=sys.stderr)
        return 2
    ev = sig["pre_trade_eval"]
    if a.dry_run:
        print(f"[DRY-RUN] 不会写入任何文件。将 {action}：")
        print(json.dumps(sig, ensure_ascii=False, indent=2))
        return 0
    dump_atomic(p["active"], active)
    print(f"[OK] {action} {sig['signal_id']} · 评估 {ev['verdict']}（{ev['verdict_label']}）· "
          f"活跃机会 {len(active['signals'])} 条")
    return 0


OUTCOME_LABEL = {
    "tp1": "到达 TP1", "stop_loss": "触及官方止损", "horizon_expired": "超时效",
    "broken_rs": "破右肩", "missed_reached_fib10": "未入场先触 fib 1.0（错失）",
}


def cmd_close(a, root):
    p = paths(root)
    active = load_active(p)
    sig = next((s for s in active["signals"] if s.get("signal_id") == a.signal_id), None)
    ledger_obj = load(p["ledger"], {"cases": []})
    cases = ledger_obj.get("cases", [])
    case_id = a.case_id or ("S_" + re.sub(r"[^A-Za-z0-9_]", "_", a.signal_id))[:60]
    already = any(c.get("case_id") == case_id or c.get("source_signal_id") == a.signal_id for c in cases)
    if sig is None and not (a.archive and already):
        print(f"[SKIP] active_signals.json 中无 {a.signal_id}（可能已摘牌）" + ("；账本亦无归档记录" if a.archive else ""))
        return 0
    outcome = a.outcome
    if outcome == "tp1":
        category = "good_practice"
    elif outcome == "missed_reached_fib10":
        category = "good_imperfect"
    else:
        category = "failure_lesson"
    if a.category:
        category = a.category
    ev = (sig or {}).get("pre_trade_eval")
    if sig is None:
        ev = next((c.get("pre_trade_eval") for c in cases if c.get("case_id") == case_id), None)

    etags = [t.strip() for t in (a.error_tags or "").split(",") if t.strip()]
    valid = {r["tag"] for r in load(p["rules"], {"rules": []})["rules"]}
    unknown = [t for t in etags if t not in valid]
    if unknown:
        print(f"[REJECT] 未知 error_tags {unknown}", file=sys.stderr)
        return 2
    if a.note and privacy_problems({"note": a.note}):
        print("[REJECT] --note 含隐私信息", file=sys.stderr)
        return 2

    plan = {
        "remove_from_active": sig is not None,
        "archive": bool(a.archive),
        "archive_skip_duplicate": already,
        "case_id": case_id if a.archive else None,
        "category": category if a.archive else None,
        "outcome": outcome,
    }
    if a.dry_run:
        print("[DRY-RUN] 不会写入任何文件。计划：")
        print(json.dumps(plan, ensure_ascii=False, indent=2))
        return 0

    if a.archive and not already and sig is not None:
        d = a.date or (sig.get("detected_at_bj") or now_bj_iso())[:10]
        r_mult = None
        if a.net_r is not None:
            r_mult = f"{a.net_r:+.1f}R"
        elif outcome == "stop_loss":
            r_mult = "-1.0R"
        ev_txt = ""
        if ev:
            ev_txt = f"开仓前评估：{ev.get('verdict_label', ev.get('verdict'))}。"
        summary = (f"官方信号终态回流：{sig['symbol']} {sig['tf']} {side_label(sig['direction'])}，"
                   f"结局 {OUTCOME_LABEL[outcome]}。{ev_txt}" + (a.note or ""))
        title = f"{sig['tf']}{side_label(sig['direction'])} · {sig['symbol']} · 终态回流（{OUTCOME_LABEL[outcome]}）"
        cmd = [sys.executable, os.path.join(root, "scripts", "push_review_case.py"),
               "--case-id", case_id, "--category", category, "--source", a.source,
               "--symbol", sig["symbol"], "--tf", sig["tf"], "--side", side_label(sig["direction"]),
               "--date", d, "--title", title, "--summary", summary,
               "--absorbed", a.absorbed or "终态自动回流样本：对照开仓前评估结论与实际结局，持续累计评估准确率。",
               "--error-tags", ",".join(etags)]
        if r_mult:
            cmd += ["--r-multiple=" + r_mult]  # 负 R 以 "=" 形式传入，避免被 argparse 当成选项
        cp = sig.get("chart_path")
        if cp and os.path.isfile(os.path.join(root, cp)):
            cmd += ["--image", os.path.join(root, cp)]
        for img in a.image:
            cmd += ["--image", img]
        r = subprocess.run(cmd, capture_output=True, text=True)
        sys.stdout.write(r.stdout)
        if r.returncode != 0:
            sys.stderr.write(r.stderr)
            return r.returncode
        ledger_obj = load(p["ledger"], {"cases": []})
        for c in ledger_obj["cases"]:
            if c.get("case_id") == case_id:
                c["source_signal_id"] = a.signal_id
                c["outcome"] = outcome
                if ev:
                    c["pre_trade_eval"] = ev
                c["signal_snapshot"] = {k: sig.get(k) for k in (
                    "exchange", "stage", "entry_price", "stop_loss", "tp1", "rr", "market_regime",
                    "cluster_count", "remaining_to_fib10_pct", "defect_flags", "neckline_angle_deg")}
        if privacy_problems(ledger_obj):
            print("[REJECT] 归档后 review_ledger.json 隐私扫描未通过（请人工核查）", file=sys.stderr)
        dump_atomic(p["ledger"], ledger_obj)
    elif a.archive and already:
        print(f"[SKIP] {case_id} 已在 review_ledger.json（幂等，不重复归档）")

    if sig is not None:
        active["signals"] = [s for s in active["signals"] if s.get("signal_id") != a.signal_id]
        active["updated_at_bj"] = now_bj_iso()
        dump_atomic(p["active"], active)
        print(f"[OK] 摘牌 {a.signal_id} · 剩余活跃机会 {len(active['signals'])} 条")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="hs-review-hub v2.2 active signals sync (upsert / close)")
    ap.add_argument("--repo-root", default=os.path.dirname(SCRIPT_DIR))
    ap.add_argument("--dry-run", action="store_true", help="只打印，不写任何文件")
    sub = ap.add_subparsers(dest="cmd", required=True)

    u = sub.add_parser("upsert", help="写入或更新一条活跃过门机会")
    u.add_argument("--signal-id", required=True)
    u.add_argument("--symbol", required=True)
    u.add_argument("--exchange", default="binance", choices=["binance", "okx"])
    u.add_argument("--tf", required=True, choices=list(TFS))
    u.add_argument("--direction", required=True, choices=["short", "long"])
    u.add_argument("--stage", required=True, choices=list(STAGES))
    u.add_argument("--entry", required=True, type=float)
    u.add_argument("--stop", required=True, type=float)
    u.add_argument("--tp1", type=float, default=None)
    u.add_argument("--rr", type=float, default=None, help="可选；缺省按入场/止损/TP1 自动计算")
    u.add_argument("--neckline-angle-deg", type=float, default=None)
    u.add_argument("--market-regime", default="neutral", choices=list(REGIMES))
    u.add_argument("--cluster-count", type=int, default=1)
    u.add_argument("--remaining-to-fib10-pct", type=float, default=None)
    u.add_argument("--defect-flags", default="", help="逗号分隔：" + ",".join(DEFECT_FLAGS))
    u.add_argument("--chart-path", default=None, help="仓库内脱敏图相对路径 assets/charts/...")
    u.add_argument("--detected-at-bj", default=None)
    u.add_argument("--dry-run", action="store_true", default=argparse.SUPPRESS)
    u.add_argument("--repo-root", default=argparse.SUPPRESS)

    c = sub.add_parser("close", help="终态摘牌，可选归档进 review_ledger.json")
    c.add_argument("--signal-id", required=True)
    c.add_argument("--outcome", required=True, choices=list(OUTCOMES))
    c.add_argument("--archive", action="store_true", help="同时归档进 review_ledger.json")
    c.add_argument("--net-r", type=float, default=None, help="净 R 倍数（只存 R，不存金额）")
    c.add_argument("--category", choices=["good_practice", "good_imperfect", "failure_lesson"], default=None)
    c.add_argument("--source", choices=["official_oos", "live_manual"], default="official_oos")
    c.add_argument("--date", default=None, help="归档日期 YYYY-MM-DD，缺省取信号发现日")
    c.add_argument("--case-id", default=None)
    c.add_argument("--error-tags", default="")
    c.add_argument("--note", default=None)
    c.add_argument("--absorbed", default=None)
    c.add_argument("--image", action="append", default=[])
    c.add_argument("--dry-run", action="store_true", default=argparse.SUPPRESS)
    c.add_argument("--repo-root", default=argparse.SUPPRESS)

    a = ap.parse_args(argv)
    root = os.path.abspath(a.repo_root)
    return cmd_upsert(a, root) if a.cmd == "upsert" else cmd_close(a, root)


if __name__ == "__main__":
    sys.exit(main())
