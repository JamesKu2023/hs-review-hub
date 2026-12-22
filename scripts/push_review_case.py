#!/usr/bin/env python3
"""
Track B Standard CLI: push_review_case.py
Automatically ingests a new review case (with optional image resize/sanitize),
deduplicates into data/review_ledger.json, recalculates data/lesson_rules.json
three-state radar (red/yellow/green), updates periodic metadata, and optionally
git commits & pushes to GitHub Pages (live in ~30s).
"""
import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEDGER_PATH = os.path.join(REPO_ROOT, "data", "review_ledger.json")
RULES_PATH = os.path.join(REPO_ROOT, "data", "lesson_rules.json")
PERIODIC_PATH = os.path.join(REPO_ROOT, "data", "periodic_summaries.json")
CHARTS_DIR = os.path.join(REPO_ROOT, "assets", "charts")


def sanitize_text(s: str) -> str:
    if not s:
        return ""
    s = re.sub(r"[+-]?\d+(?:\.\d+)?\s*U(?:SDT)?(?![a-zA-Z])", "[已脱敏]", s)
    s = re.sub(r"\b\d{1,3}(?:,\d{3})+\s*张", "[已脱敏仓位]", s)
    return s


def _is_same_file(a: str, b: str) -> bool:
    """True when two paths resolve to the same file on disk (incl. symlinks / hardlinks)."""
    try:
        if os.path.exists(a) and os.path.exists(b):
            return os.path.samefile(a, b)
    except OSError:
        pass
    return os.path.realpath(a) == os.path.realpath(b)


def process_image(src_path: str, dest_name: str, crop_top: int = 0) -> str:
    os.makedirs(CHARTS_DIR, exist_ok=True)
    out_path = os.path.join(CHARTS_DIR, dest_name)
    # v2.1 fix: when the source already IS the destination chart (same path), never
    # re-open/re-save it (Pillow/shutil would truncate or raise SameFileError and
    # could wipe the image). Keep it untouched and just reference it.
    if _is_same_file(src_path, out_path):
        return f"assets/charts/{dest_name}"
    try:
        from PIL import Image
        im = Image.open(src_path).convert("RGB")
        if crop_top > 0 and im.height > crop_top + 100:
            im = im.crop((0, crop_top, im.width, im.height))
        if im.width > 1600:
            nh = int(im.height * (1600 / im.width))
            im = im.resize((1600, nh), Image.Resampling.LANCZOS)
        im.save(out_path, "JPEG", quality=88, optimize=True)
    except ImportError:
        shutil.copy2(src_path, out_path)
    return f"assets/charts/{dest_name}"


def recalculate_rules(cases: list, rules_obj: dict, now_bj: str) -> dict:
    chrono = sorted(cases, key=lambda x: (x["date"], x["case_id"]))
    latest_date = datetime.date.fromisoformat(chrono[-1]["date"]) if chrono else datetime.date.today()
    recent_10_ids = {c["case_id"] for c in chrono[-10:]}

    for r in rules_obj["rules"]:
        tag = r["tag"]
        hits = [c for c in chrono if tag in (c.get("error_tags") or [])]
        r["count"] = len(hits)
        r["last_seen"] = hits[-1]["date"] if hits else None
        if hits:
            last_idx = max(i for i, c in enumerate(chrono) if tag in (c.get("error_tags") or []))
            streak = len(chrono) - 1 - last_idx
        else:
            streak = len(chrono)
        r["zero_recurrence_streak"] = streak
        hits_7d = sum(1 for c in hits if (latest_date - datetime.date.fromisoformat(c["date"])).days <= 7)
        r["hits_7d"] = hits_7d
        in_recent_10 = any(c["case_id"] in recent_10_ids for c in hits)

        if r["count"] == 0:
            r["status"] = "green"
        elif in_recent_10 or hits_7d >= 2:
            r["status"] = "red"
        elif streak >= 20:
            r["status"] = "green"
        elif streak >= 10:
            r["status"] = "yellow"
        else:
            r["status"] = "red"
        r["case_ids"] = [c["case_id"] for c in reversed(hits)]

    order_rank = {"red": 0, "yellow": 1, "green": 2}
    rules_obj["rules"].sort(key=lambda r: (order_rank[r["status"]], -r["count"], r["zero_recurrence_streak"]))
    rules_obj["total_cases"] = len(cases)
    rules_obj["updated_at_bj"] = now_bj
    return rules_obj


def main():
    p = argparse.ArgumentParser(description="Ingest a desensitized trading review case into hs-review-hub")
    p.add_argument("--case-id", help="Unique case ID (auto-generated if omitted)")
    p.add_argument("--category", required=True, choices=["good_practice", "good_imperfect", "failure_lesson"])
    p.add_argument("--source", required=True, choices=["official_oos", "live_manual", "ad_hoc_shot"])
    p.add_argument("--symbol", required=True)
    p.add_argument("--tf", required=True, choices=["15m", "1H", "4H"])
    p.add_argument("--side", required=True)
    p.add_argument("--date", default=datetime.date.today().isoformat(), help="YYYY-MM-DD (Beijing)")
    p.add_argument("--title", required=True)
    p.add_argument("--summary", required=True)
    p.add_argument("--absorbed", default="已入库持续跟踪。")
    p.add_argument("--r-multiple", default=None)
    p.add_argument("--cluster-id", default=None)
    p.add_argument("--error-tags", default="", help="Comma-separated standardized error tags")
    p.add_argument("--image", action="append", default=[], help="Path(s) to desensitized chart image(s)")
    p.add_argument("--crop-top", type=int, default=0, help="Optional top pixels to crop (browser bar)")
    p.add_argument("--push", action="store_true", help="Automatically git add, commit, and push")
    args = p.parse_args()

    with open(LEDGER_PATH, encoding="utf-8") as f:
        ledger_obj = json.load(f)
    with open(RULES_PATH, encoding="utf-8") as f:
        rules_obj = json.load(f)
    with open(PERIODIC_PATH, encoding="utf-8") as f:
        periodic_obj = json.load(f)

    cases = ledger_obj["cases"]
    dt = datetime.date.fromisoformat(args.date)
    iso_y, iso_w, _ = dt.isocalendar()
    iso_week = f"{iso_y}-W{iso_w:02d}"
    month = args.date[:7]

    case_id = args.case_id or f"C{dt.strftime('%m%d')}_{len(cases)+1:03d}"
    if any(c["case_id"] == case_id for c in cases):
        print(f"[SKIP] Case {case_id} already exists in review_ledger.json")
        sys.exit(0)

    valid_tags = {r["tag"] for r in rules_obj["rules"]}
    etags = [t.strip() for t in args.error_tags.split(",") if t.strip()]
    unknown = [t for t in etags if t not in valid_tags]
    if unknown:
        print(f"[ERROR] Unknown error_tags: {unknown}. Valid: {sorted(valid_tags)}", file=sys.stderr)
        sys.exit(1)

    img_rels = []
    for i, src in enumerate(args.image, start=1):
        if os.path.exists(src):
            rel = process_image(src, f"{case_id}_{i:02d}.jpg", crop_top=args.crop_top)
            img_rels.append(rel)

    now_bj = (datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8)))).strftime("%Y-%m-%d %H:%M (UTC+8)")
    new_case = {
        "case_id": case_id,
        "category": args.category,
        "ledger_type": args.source,
        "symbol": args.symbol,
        "tf": args.tf,
        "side": args.side,
        "date": args.date,
        "iso_week": iso_week,
        "month": month,
        "title": sanitize_text(args.title),
        "summary": sanitize_text(args.summary),
        "absorbed": sanitize_text(args.absorbed),
        "r_multiple": args.r_multiple,
        "cluster_id": args.cluster_id,
        "error_tags": etags,
        "images": img_rels,
        "script_vs_actual": {
            "entry": "自动入库：待补充或由官方剧本同步",
            "sizing": "按单笔可亏上限核算",
            "sl_move": "按两步移损规则跟踪",
            "tp_split": "50% / 30% / 20% 三段止盈",
            "cleanup": "全平归零双清普通单与条件单",
        },
    }

    cases.append(new_case)
    cases.sort(key=lambda x: (x["date"], x["case_id"]), reverse=True)
    ledger_obj["updated_at_bj"] = now_bj
    recalculate_rules(cases, rules_obj, now_bj)
    periodic_obj["updated_at_bj"] = now_bj

    with open(LEDGER_PATH, "w", encoding="utf-8") as f:
        json.dump(ledger_obj, f, ensure_ascii=False, indent=2)
    with open(RULES_PATH, "w", encoding="utf-8") as f:
        json.dump(rules_obj, f, ensure_ascii=False, indent=2)
    with open(PERIODIC_PATH, "w", encoding="utf-8") as f:
        json.dump(periodic_obj, f, ensure_ascii=False, indent=2)

    print(f"[OK] Added {case_id} ({args.symbol} {args.tf}) -> total {len(cases)} cases.")

    if args.push:
        subprocess.run(["git", "add", "data/", "assets/charts/"], cwd=REPO_ROOT, check=True)
        subprocess.run(["git", "commit", "-m", f"review: add {case_id} {args.symbol} ({args.category})"], cwd=REPO_ROOT, check=True)
        subprocess.run(["git", "push", "origin", "main"], cwd=REPO_ROOT, check=True)
        print("[OK] Pushed to origin/main; GitHub Pages will refresh in ~30s.")


if __name__ == "__main__":
    main()
