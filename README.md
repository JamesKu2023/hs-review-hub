# 头肩交易思想库 · HS Review Hub

永久固定网址（手机 Safari「添加到主屏幕」即原生 PWA，电脑书签直开）：
**https://jamesku2023.github.io/hs-review-hub/**

## 核心模块
1. **重复犯错雷达**：固化 12 项红线标签（形态 5 项 + 风控执行 7 项），由数据自动驱动红 / 黄 / 绿三态状态机（近 10 单出现或 7 天复发 ≥2 次亮红灯；已封堵且连 10–19 单零复发黄灯；连 ≥20 单零复发转绿灯，复发自动翻红），支持勾选同步至开单前核对条。
2. **三类案例思想库**：覆盖「01 成功经验 / 02 成功未最大化 / 03 失败教训」全量脱敏图文案例，内置全屏看图、三账隔离筛选（官方主账 OOS / 实盘副账 / 历史截图）与「官方剧本 vs 实际路径」5 行对照。
3. **每周 / 每月整体复盘**：自动按 ISO 周（`YYYY-Www`）与自然月（`YYYY-MM`）汇总新增案例、三类占比、高频错误 Top 3，叠加结构化周报/月报总结卡，并独立追踪官方 OOS 50 单样本进度（实盘副账与历史截图硬隔离不污染 OOS）。
4. **跨所零心算抄单器 & 开单前核对条**：自动核算 1.25× 安全缓冲最高整数杠杆、名义仓位、币安/欧易倍数对照价（含 1000× 计价差异）、50/30/20 三段止盈与 TP1 后含费保本移损价。

## 目录规范
```text
hs-review-hub/
├── index.html                   # 纯静态 PWA 入口
├── styles.css                   # 暗色交易终端主题（适配手机与桌面）
├── app.js                       # 前端交互、状态机展示、周/月聚合与抄单器
├── manifest.webmanifest         # PWA 清单
├── sw.js                        # 离线外壳缓存（data/*.json 采用 Network-First）
├── assets/charts/               # 全量隐私脱敏后的复盘 K 线图
├── data/
│   ├── review_ledger.json       # 三类案例主账本（含 ledger_type 硬分轨）
│   ├── lesson_rules.json        # 12 项错误标签红/黄/绿自动状态机
│   └── periodic_summaries.json  # 每周 / 每月结构化复盘总结卡
└── scripts/
    └── push_review_case.py      # 轨 B 标准自动入库 CLI
```

## 双轨可持续自动入库
- **轨 A（官方信号终态全自动，`hs-scanner` GitHub Actions）**：监听 `stage_tracking_followup_state.json` 新进入终态的票（TP1 / 止损 / 过期 / 错失），生成脱敏终态 K 线图后调用 `scripts/push_review_case.py --source official_oos ... --push` 或直接通过 GitHub Contents API 提交到本仓库 `main` 分支。
- **轨 B（实盘结单 / 聊天截图一键入库）**：
```bash
python3 scripts/push_review_case.py \
  --category failure_lesson \
  --source live_manual \
  --symbol BTCUSDT \
  --tf 15m \
  --side 头肩顶做空 \
  --date 2026-12-23 \
  --title "示例复盘标题" \
  --summary "脱敏后的核心复盘摘要（不含真实余额/UID/单号）" \
  --error-tags "counter_trend_cluster,missed_be_lock" \
  --image /path/to/sanitized_chart.png \
  --push
```

## 隐私脱敏规范（Public 仓库铁律）
本仓库为公开库，所有提交均严禁包含 API Key/Secret、账户 UID、真实余额、真实 USDT 盈亏金额、委托单号或个人隐私；实盘截图须先脱敏资金与无关仓位后再入库。
