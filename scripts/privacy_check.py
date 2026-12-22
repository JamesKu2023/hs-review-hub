#!/usr/bin/env python3
"""
privacy_check.py — hs-review-hub 公开站隐私硬门 + 数据完整性校验（v2.2，含 active_signals.json）

扫描范围：
  * data/*.json        —— 零容忍严格校验（绝对金额、余额/保证金数字、持仓张数、UID、订单号、
                          邮箱、API Key/Secret/Token、本机路径）
  * 前端静态文件        —— index.html / app.js / styles.css / sw.js / manifest.webmanifest / README.md
                          （规则说明文字本身如「零账户余额/UID/密钥」不含数字，不会误报；
                           抄单器界面的「单笔最大可亏 (USDT)」是输入框标签，同样不含金额数字）

完整性：
  * 所有 JSON 可解析且满足最小 Schema（必填字段、枚举值、日期格式）
  * review_ledger.json 引用的每张图都存在于仓库；assets/charts 中无孤儿图时提示（不阻断）
  * error_tags 必须是 lesson_rules.json 中的标准标签

退出码：0 = 全绿；1 = 发现泄露或完整性问题。
用法：python3 scripts/privacy_check.py [--root <repo>] [--json]
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_ROOT = os.path.dirname(HERE)

STATIC_FILES = ["index.html", "app.js", "styles.css", "sw.js", "manifest.webmanifest", "README.md"]

RULES = [
    # (名称, 正则)
    ("绝对金额(USDT/USD)", re.compile(r"[+-]?\d+(?:[.,]\d+)?\s*(?:USDT|USD)(?![A-Za-z])")),
    ("绝对金额(U)", re.compile(r"[+-]?\d+(?:[.,]\d+)?\s*U(?![A-Za-z0-9])")),
    ("余额/保证金/权益数字", re.compile(r"(余额|账户权益|钱包余额|保证金余额|可用余额)\s*[:：=]?\s*[+-]?\d")),
    ("持仓张数", re.compile(r"(?<![\d.])\d[\d,]*(?:\.\d+)?\s*张(?!图|截图|同一|同案例|复盘|照片|图片)")),
    ("持仓数量(张)", re.compile(r"(持仓|仓位|张数)\s*[:：=]?\s*[+-]?\d[\d,.]*\s*(张|个)?")),
    ("UID", re.compile(r"\bUID\b\s*[:：=#]\s*\d+", re.I)),
    ("订单号", re.compile(r"(订单号|委托号|order[_\s-]?id|algoId|clientOrderId)\s*[:：=#]\s*[A-Za-z0-9-]{4,}", re.I)),
    ("邮箱", re.compile(r"[\w.+-]+@[\w-]+\.[A-Za-z]{2,}")),
    ("API Key/Secret/Token 值", re.compile(
        r"(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|"
        r"(?:api[_\s-]?key|api[_\s-]?secret|secret[_\s-]?key|access[_\s-]?token)\s*[:：=]\s*['\"]?[A-Za-z0-9_\-]{16,})",
        re.I)),
    ("疑似币安 API 密钥(64位)", re.compile(r"(?<![A-Za-z0-9])[A-Za-z0-9]{64}(?![A-Za-z0-9])")),
    ("本机路径", re.compile(r"(/Users/[^\s\"']+|/home/[^\s/\"']+/|[A-Za-z]:\\\\[^\s\"']+)")),
]

# 数据文件中禁止出现的字段名（防止把余额/张数/单号作为结构化字段写入）
FORBIDDEN_KEYS = re.compile(
    r"^(balance|equity|wallet|pnl_usd|pnl_usdt|realized_pnl|unrealized_pnl|qty|quantity|contracts|"
    r"position_size|size_usd|margin_usd|uid|user_id|order_id|orderid|api_key|api_secret|secret|token)$",
    re.I,
)

CASE_REQUIRED = {
    "case_id": str, "category": str, "ledger_type": str, "symbol": str, "tf": str, "side": str,
    "date": str, "iso_week": str, "month": str, "title": str, "summary": str, "absorbed": str,
    "error_tags": list, "images": list,
}
CATEGORIES = {"good_practice", "good_imperfect", "failure_lesson"}
LEDGERS = {"official_oos", "live_manual", "ad_hoc_shot"}
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _walk_strings(obj, path=""):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield ("__key__", str(k), f"{path}.{k}")
            yield from _walk_strings(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _walk_strings(v, f"{path}[{i}]")
    elif isinstance(obj, str):
        yield ("__str__", obj, path)
    elif isinstance(obj, (int, float)) and not isinstance(obj, bool):
        yield ("__num__", obj, path)


KEY64_RULE = "疑似币安 API 密钥(64位)"
# hs-scanner 自动入库写入的事件指纹形如 evt-<64位十六进制>，是去重用的公开哈希，不是密钥。
EVENT_ID_RE = re.compile(r"evt-[0-9a-f]{64}")


def _is_event_fingerprint(text, m, name):
    if name != KEY64_RULE:
        return False
    start = m.start()
    return start >= 4 and text[start - 4:start] == "evt-" and bool(re.fullmatch(r"[0-9a-f]{64}", m.group(0)))


def scan_text(text, where, findings):
    for lineno, line in enumerate(text.splitlines(), start=1):
        for name, pat in RULES:
            for m in pat.finditer(line):
                if _is_event_fingerprint(line, m, name):
                    continue
                findings.append({"file": where, "line": lineno, "rule": name, "match": m.group(0)[:80]})


def scan_json(obj, where, findings):
    for kind, val, path in _walk_strings(obj):
        if kind == "__key__":
            if FORBIDDEN_KEYS.match(val):
                findings.append({"file": where, "line": path, "rule": "禁止的隐私字段名", "match": val})
        elif kind == "__str__":
            for name, pat in RULES:
                m = next((x for x in pat.finditer(val) if not _is_event_fingerprint(val, x, name)), None)
                if m:
                    findings.append({"file": where, "line": path, "rule": name, "match": m.group(0)[:80]})


def check_schema(root, data, errors, info):
    ledger = data.get("review_ledger.json")
    rules = data.get("lesson_rules.json")
    periodic = data.get("periodic_summaries.json")
    if not isinstance(ledger, dict) or not isinstance(ledger.get("cases"), list):
        errors.append("review_ledger.json: 缺少 cases 数组")
        return
    if not isinstance(rules, dict) or not isinstance(rules.get("rules"), list):
        errors.append("lesson_rules.json: 缺少 rules 数组")
        return
    if not isinstance(periodic, dict) or "weekly" not in periodic or "monthly" not in periodic:
        errors.append("periodic_summaries.json: 缺少 weekly/monthly")

    valid_tags = set()
    for r in rules["rules"]:
        for k in ("tag", "name", "status", "count"):
            if k not in r:
                errors.append(f"lesson_rules.json: 规则缺少字段 {k}")
        if r.get("status") not in ("red", "yellow", "green"):
            errors.append(f"lesson_rules.json: {r.get('tag')} status 非法 {r.get('status')}")
        valid_tags.add(r.get("tag"))

    ids = set()
    refs = []
    for i, c in enumerate(ledger["cases"]):
        cid = c.get("case_id", f"#{i}")
        for k, t in CASE_REQUIRED.items():
            if k not in c:
                errors.append(f"review_ledger.json: {cid} 缺少字段 {k}")
            elif not isinstance(c[k], t):
                errors.append(f"review_ledger.json: {cid}.{k} 类型错误")
        if cid in ids:
            errors.append(f"review_ledger.json: case_id 重复 {cid}")
        ids.add(cid)
        if c.get("category") not in CATEGORIES:
            errors.append(f"review_ledger.json: {cid} category 非法 {c.get('category')}")
        if c.get("ledger_type") not in LEDGERS:
            errors.append(f"review_ledger.json: {cid} ledger_type 非法 {c.get('ledger_type')}")
        if not DATE_RE.match(str(c.get("date", ""))):
            errors.append(f"review_ledger.json: {cid} date 格式错误 {c.get('date')}")
        for t in c.get("error_tags") or []:
            if t not in valid_tags:
                errors.append(f"review_ledger.json: {cid} 未知 error_tag {t}")
        for img in c.get("images") or []:
            refs.append((cid, img))
            if not isinstance(img, str) or not img.startswith("assets/charts/"):
                errors.append(f"review_ledger.json: {cid} 图片路径非法 {img}")
                continue
            fp = os.path.join(root, img)
            if not os.path.isfile(fp):
                errors.append(f"review_ledger.json: {cid} 引用图片不存在 {img}")
            elif os.path.getsize(fp) < 1024:
                errors.append(f"review_ledger.json: {cid} 引用图片疑似损坏/被清空 {img} ({os.path.getsize(fp)} bytes)")

    charts_dir = os.path.join(root, "assets", "charts")
    on_disk = set()
    if os.path.isdir(charts_dir):
        on_disk = {f"assets/charts/{f}" for f in os.listdir(charts_dir) if not f.startswith(".")}
    orphans = sorted(on_disk - {img for _, img in refs})
    info["cases"] = len(ledger["cases"])
    info["image_refs"] = len(refs)
    info["unique_images"] = len({img for _, img in refs})
    info["images_on_disk"] = len(on_disk)
    info["orphan_images"] = orphans

    avoided = data.get("avoided_traps.json")
    if avoided is not None:
        if not isinstance(avoided, dict) or not isinstance(avoided.get("items"), list):
            errors.append("avoided_traps.json: 缺少 items 数组")
        else:
            for it in avoided["items"]:
                for k in ("id", "date", "symbol", "tf", "side", "related_tag", "title", "summary", "verification"):
                    if k not in it:
                        errors.append(f"avoided_traps.json: {it.get('id')} 缺少字段 {k}")
                if it.get("related_tag") not in valid_tags:
                    errors.append(f"avoided_traps.json: {it.get('id')} 未知 related_tag {it.get('related_tag')}")
                if it.get("verification") not in ("verified_avoided", "not_avoided", "rule_adopted_only", "unverified"):
                    errors.append(f"avoided_traps.json: {it.get('id')} verification 非法 {it.get('verification')}")
                for img in it.get("images") or []:
                    if not os.path.isfile(os.path.join(root, img)):
                        errors.append(f"avoided_traps.json: {it.get('id')} 引用图片不存在 {img}")
            info["avoided_items"] = len(avoided["items"])
            info["avoided_verified"] = sum(1 for it in avoided["items"] if it.get("verification") == "verified_avoided")
    valid_tags_all = {r.get("tag") for r in rules["rules"]}
    check_active_signals(root, data, errors, info, valid_tags_all)


ACTIVE_STAGES = {"first_break_prep", "stage_first_entry_hint", "retest_ready"}
ACTIVE_REGIMES = {"with_btc", "counter_btc", "neutral"}
ACTIVE_DEFECTS = {"steep_neckline", "downtrend_bounce", "weak_pattern", "low_liquidity",
                  "fake_volume", "chasing_away", "near_fib10"}
VERDICTS = {"pass", "half_size", "skip"}
ACTIVE_REQUIRED = ("signal_id", "symbol", "exchange", "tf", "direction", "stage", "entry_price", "stop_loss",
                   "detected_at_bj", "pre_trade_eval")
ACTIVE_ALLOWED = set(ACTIVE_REQUIRED) | {"tp1", "rr", "neckline_angle_deg", "market_regime", "cluster_count",
                                         "remaining_to_fib10_pct", "defect_flags", "chart_path"}


def _check_eval(ev, where, errors, valid_tags):
    if not isinstance(ev, dict):
        errors.append(f"{where}: pre_trade_eval 须为对象")
        return
    if ev.get("verdict") not in VERDICTS:
        errors.append(f"{where}: pre_trade_eval.verdict 非法 {ev.get('verdict')}")
    for k in ("matched_rules", "reasons", "similar_case_ids"):
        if not isinstance(ev.get(k), list):
            errors.append(f"{where}: pre_trade_eval.{k} 须为数组")
    for t in ev.get("matched_rules") or []:
        if valid_tags and t not in valid_tags:
            errors.append(f"{where}: pre_trade_eval 未知 matched_rule {t}")


def check_active_signals(root, data, errors, info, valid_tags):
    """v2.2：data/active_signals.json Schema 校验（文件不存在时跳过，兼容旧副本）。"""
    obj = data.get("active_signals.json")
    if obj is None:
        return
    w = "active_signals.json"
    if not isinstance(obj, dict):
        errors.append(f"{w}: 顶层须为对象")
        return
    if obj.get("schema_version") != "2.2":
        errors.append(f"{w}: schema_version 须为 \"2.2\"")
    if not isinstance(obj.get("updated_at_bj"), str):
        errors.append(f"{w}: 缺少 updated_at_bj")
    extra = set(obj) - {"schema_version", "updated_at_bj", "signals"}
    if extra:
        errors.append(f"{w}: 顶层出现未定义字段 {sorted(extra)}")
    sigs = obj.get("signals")
    if not isinstance(sigs, list):
        errors.append(f"{w}: signals 须为数组")
        return
    ids = set()
    for i, s in enumerate(sigs):
        if not isinstance(s, dict):
            errors.append(f"{w}: signals[{i}] 须为对象")
            continue
        sid = s.get("signal_id", f"#{i}")
        for k in ACTIVE_REQUIRED:
            if k not in s:
                errors.append(f"{w}: {sid} 缺少字段 {k}")
        ex = set(s) - ACTIVE_ALLOWED
        if ex:
            errors.append(f"{w}: {sid} 出现未定义字段 {sorted(ex)}（公开站只允许脱敏白名单字段）")
        if sid in ids:
            errors.append(f"{w}: signal_id 重复 {sid}")
        ids.add(sid)
        if not re.match(r"^[A-Za-z0-9_.:\-]{3,120}$", str(sid)):
            errors.append(f"{w}: {sid} signal_id 格式非法")
        if s.get("exchange") not in ("binance", "okx"):
            errors.append(f"{w}: {sid} exchange 非法 {s.get('exchange')}")
        if s.get("tf") not in ("15m", "1H", "4H"):
            errors.append(f"{w}: {sid} tf 非法 {s.get('tf')}")
        if s.get("direction") not in ("short", "long"):
            errors.append(f"{w}: {sid} direction 非法 {s.get('direction')}")
        if s.get("stage") not in ACTIVE_STAGES:
            errors.append(f"{w}: {sid} stage 非法 {s.get('stage')}")
        if "market_regime" in s and s.get("market_regime") not in ACTIVE_REGIMES:
            errors.append(f"{w}: {sid} market_regime 非法 {s.get('market_regime')}")
        for f in s.get("defect_flags") or []:
            if f not in ACTIVE_DEFECTS:
                errors.append(f"{w}: {sid} 未知 defect_flag {f}")
        for k in ("entry_price", "stop_loss"):
            v = s.get(k)
            if not isinstance(v, (int, float)) or isinstance(v, bool) or v <= 0:
                errors.append(f"{w}: {sid} {k} 须为正数")
        for k in ("tp1", "rr", "neckline_angle_deg", "remaining_to_fib10_pct", "cluster_count"):
            v = s.get(k)
            if v is not None and (not isinstance(v, (int, float)) or isinstance(v, bool)):
                errors.append(f"{w}: {sid} {k} 须为数字或 null")
        cp = s.get("chart_path")
        if cp is not None:
            if not isinstance(cp, str) or not cp.startswith("assets/charts/") or ".." in cp:
                errors.append(f"{w}: {sid} chart_path 非法 {cp}")
            elif not os.path.isfile(os.path.join(root, cp)):
                errors.append(f"{w}: {sid} chart_path 不存在 {cp}")
        if "pre_trade_eval" in s:
            _check_eval(s["pre_trade_eval"], f"{w}: {sid}", errors, valid_tags)
    info["active_signals"] = len(sigs)

    ledger = data.get("review_ledger.json") or {}
    n_eval = 0
    for c in ledger.get("cases", []) if isinstance(ledger, dict) else []:
        if "pre_trade_eval" in c:
            n_eval += 1
            _check_eval(c["pre_trade_eval"], f"review_ledger.json: {c.get('case_id')}", errors, valid_tags)
    info["ledger_with_eval"] = n_eval


def run(root):
    findings, errors, info = [], [], {}
    data = {}
    data_dir = os.path.join(root, "data")
    for fn in sorted(os.listdir(data_dir)):
        if not fn.endswith(".json"):
            continue
        fp = os.path.join(data_dir, fn)
        raw = open(fp, encoding="utf-8").read()
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError as e:
            errors.append(f"data/{fn}: JSON 解析失败 {e}")
            continue
        data[fn] = obj
        scan_json(obj, f"data/{fn}", findings)
    for fn in STATIC_FILES:
        fp = os.path.join(root, fn)
        if os.path.isfile(fp):
            scan_text(open(fp, encoding="utf-8").read(), fn, findings)
    check_schema(root, data, errors, info)
    return findings, errors, info


def main(argv=None):
    ap = argparse.ArgumentParser(description="hs-review-hub privacy guard & integrity check")
    ap.add_argument("--root", default=DEFAULT_ROOT)
    ap.add_argument("--json", action="store_true", help="以 JSON 输出结果")
    a = ap.parse_args(argv)
    findings, errors, info = run(os.path.abspath(a.root))
    ok = not findings and not errors
    if a.json:
        print(json.dumps({"ok": ok, "privacy_findings": findings, "integrity_errors": errors, "info": info},
                         ensure_ascii=False, indent=2))
    else:
        print(f"[privacy-guard] 案例 {info.get('cases')} 组 · 引用图片 {info.get('image_refs')} 张"
              f"（去重 {info.get('unique_images')}）· 磁盘图 {info.get('images_on_disk')} 张"
              + (f" · 避坑记录 {info.get('avoided_items')} 条（核实成功避坑 {info.get('avoided_verified')}）"
                 if "avoided_items" in info else ""))
        if "active_signals" in info:
            print(f"[privacy-guard] 活跃待评估机会 {info['active_signals']} 条 · 带事前评估的结案样本 {info.get('ledger_with_eval', 0)} 笔")
        if info.get("orphan_images"):
            print(f"[privacy-guard] 提示：未被引用的孤儿图 {len(info['orphan_images'])} 张：{info['orphan_images']}")
        for f in findings:
            print(f"[LEAK] {f['file']}:{f['line']} {f['rule']} -> {f['match']}")
        for e in errors:
            print(f"[INTEGRITY] {e}")
        print("[privacy-guard] PASS ✅ 0 泄露，数据与图片完整" if ok
              else f"[privacy-guard] FAIL ❌ 泄露 {len(findings)} 处，完整性问题 {len(errors)} 处")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
