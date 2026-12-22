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

## v2.1 升级（2026-12-22）
- **首页「开仓前 30 秒红灯必检清单」**：自动列出 `lesson_rules.json` 中 `status = red` 或近 7 天复发 ≥2 次的错因，可勾选，状态存本机 `localStorage`，带「重置新一笔检查」，全勾后显示「本次红灯必检已通过」；下方附近 7 天复发提示。
- **案例库**：新增缺陷/错因一键筛选 chips；「同批簇折叠」开关（同日同向且带同批簇标记，或同日同向 ≥3 笔，折叠为一组，点击展开）。
- **避坑正向统计**：`data/avoided_traps.json`，首页同屏对照「近 7 天红灯复发数 vs 已记录成功避坑数」。只有 `verification = verified_avoided` 计入成功避坑；`not_avoided` / `rule_adopted_only` 如实标注。
- **跨所零心算抄单器 v2.1**：内置 BTC/ETH/SOL/ENA/SHIB/PEPE/DOGE/WIF/XLM/TAO/ETC 规格预设（可手动改），支持选择输入价格所属交易所；输出两所对照价（1000× 计价差醒目标注）、50/30/20 整数拆分（余数归底仓，不足 5 步长降级）、1.25× 最高安全整数杠杆、含费保本价，并支持一键复制执行摘要。

## 币安托管实盘结单脱敏归档 `scripts/archive_live_close.py`
币安托管新仓全平、普通单与条件单双清核零后调用。只接受币种、周期、方向、入场/出场价、净 R、收益率 %、4 项执行红线布尔值与可选脱敏图；任何绝对金额、余额、张数、UID、订单号、邮箱、密钥、本机路径都会被拒绝（退出码 2）。

```bash
# 先演练（不写任何文件）
python3 scripts/archive_live_close.py   --symbol ENAUSDT --tf 15m --direction short --date 2026-12-22   --entry 0.12284 --exit 0.11751 --net-r 1.35 --return-pct 4.3   --sl-inside-liq-125x yes --cancel-pending-on-fib10 yes   --tp1-move-be yes --zero-orphan-orders yes   --dry-run

# 确认无误后去掉 --dry-run 正式入库（可加 --image 脱敏图、--push 提交推送）
```

4 项执行红线缺项 → 自动打红牌 `error_tags`：

| 参数 | 含义 | 缺项标签 |
|---|---|---|
| `--sl-inside-liq-125x` | 强平内侧原生 STOP_MARKET 且缓冲 ≥1.25× | `no_native_sl_liq_risk` |
| `--cancel-pending-on-fib10` | 触 fib 1.0 / 超时效 / 破右肩已撤未成交加仓单 | `residual_orders` |
| `--tp1-move-be` | TP1(50%) 成交后余仓止损无空窗推含费保本 | `missed_be_lock` |
| `--zero-orphan-orders` | 全平归零后普通单与条件单双清核零 | `residual_orders` |

分类：净 R < 0 → 失败教训；净 R ≥ 0 且有缺项 → 成功未最大化；净 R ≥ 0 且 4/4 通过 → 成功经验。账本类型固定 `live_manual`（实盘副账，不计入官方 OOS）。同一 `case_id` 重复调用会跳过（幂等）。入库沿用 `push_review_case.py` 口径并重算 `lesson_rules.json` 与 `periodic_summaries.json` 更新时间。

## 公开站隐私硬门
```bash
python3 scripts/privacy_check.py      # 0 泄露且数据/图片完整 → 退出码 0
python3 -m pytest -q tests            # 脚本单元测试
```
`.github/workflows/privacy-guard.yml` 在 push 到 `main` 与 pull_request 时自动运行上述两项及前端 JS 语法检查，发现泄露即失败。

## v2.2 三步联动：新机会上墙 → 开仓前历史教训自动评估 → 终态自动回流样本（2026-12-22）
- **首页顶部「🛰️ 当前待评估新机会」**（`data-module="v2.2-live-eval"`）：读取 `data/active_signals.json`。有活跃机会时展示币种 / 周期 / 方向 / 阶段 / 入场 / 止损 / TP1 / 盈亏比 / 大盘顺逆风 / 同批数、踩中的红黄灯历史教训、Top 3 最相似历史正反面案例（点击打开案例详情弹窗）、三档建议徽章（✅ 标准放行 / ⚠️ 减半慎试 / ⛔ 建议放弃）与「一键带入跨所抄单器」。无活跃机会时明确提示「当前暂无待评估的活跃过门机会」，并默认展开下方试算器。
- **🧪 开仓前即时试算评估器**：手动填币种、周期、方向、阶段、入场 / 止损 / TP1（自动算 RR）、大盘顺逆风、同日同向批次数、距 fib 1.0 剩余空间 % 与结构风险勾选，实时与 12 条雷达和历史案例碰撞。
- **🔁 事前评估闭环统计**（周/月复盘页，`data-module="v2.2-eval-accuracy"`）：按三档建议汇总带 `pre_trade_eval` 的已结案样本数、成功 / 未最大化 / 失败分布与平均净 R；暂无此类样本时如实显示 0 笔。
- 页面评估规则与 `scripts/sync_active_signal.py` 完全一致，页面按当前雷达状态当场重算；评估只作开仓前参考，不替代任何冻结硬门。

### `data/active_signals.json` 协议（Schema v2.2）
| 字段 | 类型 | 说明 |
|---|---|---|
| `schema_version` | string | 固定 `"2.2"` |
| `updated_at_bj` | string | 北京时间 ISO 字符串，如 `2026-12-22T17:40:00+08:00` |
| `signals` | array | 当前活跃、已过门、待评估机会；无活跃机会时为 `[]`，不得写入示例或虚构信号 |

`signals[]` 每条（只允许下列脱敏字段，其他字段会被隐私硬门拒绝）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `signal_id` | 是 | 全局唯一幂等键，仅字母数字 `_ . : -` |
| `symbol` | 是 | 合约名，如 `ENAUSDT`、`ETH-USDT-SWAP` |
| `exchange` | 是 | `binance` / `okx`（表示价格所属报价交易所） |
| `tf` | 是 | `15m` / `1H` / `4H` |
| `direction` | 是 | `short`（头肩顶做空）/ `long`（倒头肩做多） |
| `stage` | 是 | `first_break_prep`（15m 首破预备）/ `stage_first_entry_hint`（有效突破首次入场提示）/ `retest_ready`（回踩颈线可入） |
| `entry_price` / `stop_loss` | 是 | 入场价 / 官方止损价 |
| `tp1` | 否 | 官方 TP1 |
| `rr` | 否 | 盈亏比；缺省按入场 / 止损 / TP1 自动计算 |
| `neckline_angle_deg` | 否 | 颈线夹角（度）；绝对值 ≥15 自动视为 `steep_neckline` |
| `market_regime` | 否 | `with_btc` / `counter_btc` / `neutral` |
| `cluster_count` | 否 | 同向同批机会数，默认 1 |
| `remaining_to_fib10_pct` | 否 | 距 fib 1.0 剩余空间 %；<20 自动视为 `near_fib10` |
| `defect_flags` | 否 | 数组，取值：`steep_neckline` / `downtrend_bounce` / `weak_pattern` / `low_liquidity` / `fake_volume` / `chasing_away` / `near_fib10` |
| `chart_path` | 否 | 仓库内已脱敏图相对路径 `assets/charts/...`，或 `null` |
| `detected_at_bj` | 是 | 发现时间（北京时间 ISO） |
| `pre_trade_eval` | 是 | 自动评估：`verdict`（`pass` / `half_size` / `skip`）、`verdict_label`、`rr`、`matched_rules`、`reasons`、`similar_case_ids`、`evaluated_at_bj`、`engine` |

三档评估规则（多空镜像）：
- **建议放弃 `skip`**：盈亏比 < 1.0；或距 fib 1.0 剩余空间 < 20%；或命中 ≥2 条红灯核心结构缺陷（弱形 / 颈线明显斜 / 下跌反弹伪头肩 / 逆大盘 / 偏离颈线追单中，对应雷达当前为红灯者）。
- **减半慎试 `half_size`**：命中 1 条红灯核心缺陷；或逆大盘且同批 ≥2；或同批 ≥3；或命中黄灯；或 `first_break_prep` 尚未满有效突破确认。
- **标准放行 `pass`**：以上皆无且盈亏比 ≥ 1.0。

### `scripts/sync_active_signal.py`（供 hs-scanner / 推送例程对接）
```bash
# 1) 新机会过门并推送时：写入或更新（按 signal_id 幂等），自动算 pre_trade_eval 并做隐私扫描
python3 scripts/sync_active_signal.py upsert --signal-id ENAUSDT_15m_short_20261222T1500 \
  --symbol ENAUSDT --exchange binance --tf 15m --direction short --stage stage_first_entry_hint \
  --entry 0.12284 --stop 0.12580 --tp1 0.11751 --market-regime with_btc --cluster-count 1 \
  --remaining-to-fib10-pct 62 --defect-flags "" --dry-run     # 去掉 --dry-run 正式写入

# 2) 机会走到终态时：摘牌；--archive 同时连同开仓前 pre_trade_eval 归档进 review_ledger.json
#    outcome: tp1 / stop_loss / horizon_expired / broken_rs / missed_reached_fib10
python3 scripts/sync_active_signal.py close --signal-id ENAUSDT_15m_short_20261222T1500 \
  --outcome tp1 --net-r 2.0 --archive --dry-run
```
- `close --archive` 复用 `push_review_case.py` 同口径入库（case_id 默认 `S_<signal_id>`），写入 `source_signal_id`、`outcome`、`pre_trade_eval` 与 `signal_snapshot`，并重算雷达与周月报时间；重复调用幂等跳过。默认账本 `official_oos`，实盘可用 `--source live_manual`。
- `--dry-run` 不写任何文件；隐私或 Schema 不合格退出码 2。写入后由调用方 `git add data/ && git commit && git push` 刷新 Pages（或由 hs-scanner 侧 review-hub 同步工作流提交）。
- 归档会新增案例，官方 OOS 样本计数随之增加；若同一终态票已由 hs-scanner 轨 A 入库，请勿重复 `--archive`，只做摘牌。
