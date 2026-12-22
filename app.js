(() => {
  const CAT_LABELS = {
    good_practice: '01 成功经验',
    good_imperfect: '02 成功未最大化',
    failure_lesson: '03 失败教训',
  };
  const LEDGER_LABELS = {
    official_oos: '官方主账（样本外）',
    live_manual: '实盘副账',
    ad_hoc_shot: '历史截图',
  };
  const STATUS_LABELS = {
    red: '🔴 红灯 · 复发中',
    yellow: '🟡 黄灯 · 硬门验证中',
    green: '🟢 绿灯 · 已改正',
  };

  let ledgerData = null;
  let rulesData = null;
  let periodicData = null;
  let ruleMap = {};
  let avoidedData = null;
  let activeSignalsData = null;

  const state = {
    tab: 'radar',
    radarGroup: 'all',
    cat: 'all',
    ledger: 'all',
    tf: 'all',
    side: 'all',
    tag: 'all',
    search: '',
    periodFilter: null,
    periodicMode: 'weekly',
    pinnedTags: JSON.parse(localStorage.getItem('hs_pinned_tags') || 'null'),
    checkedTags: JSON.parse(localStorage.getItem('hs_checked_tags') || '{}'),
    redChecks: JSON.parse(localStorage.getItem('hs_redcheck_v21') || '{}'),
    foldClusters: localStorage.getItem('hs_fold_clusters_v21') === '1',
    expandedClusters: {},
    lbImages: [],
    lbTitle: '',
    lbIndex: 0,
  };

  function savePinned() {
    localStorage.setItem('hs_pinned_tags', JSON.stringify(state.pinnedTags));
  }
  function saveChecked() {
    localStorage.setItem('hs_checked_tags', JSON.stringify(state.checkedTags));
  }

  // 前台一律展示直白中文：把自动入库文案里的内部英文枚举与代码名翻译掉（不改账本原始数据）
  const PLAIN_CN = [
    [/invalidated_before_valid_break/g, '有效突破前形态失效'],
    [/missed_reached_fib10/g, '未入场先触斐波那契 1.0（错失）'],
    [/horizon_expired_stale|horizon_expired/g, '超过跟踪时限'],
    [/already_realized_skip|already_realized/g, '行情已走完'],
    [/分类 good_practice/g, '归类：成功经验'],
    [/分类 good_imperfect/g, '归类：成功未最大化'],
    [/分类 failure_lesson/g, '归类：失败教训'],
    [/\bgood_practice\b/g, '成功经验'],
    [/\bgood_imperfect\b/g, '成功未最大化'],
    [/\bfailure_lesson\b/g, '失败教训'],
    [/\bcull_decision\b/g, '形态淘汰门'],
    [/\bSTOP_MARKET\b/g, '市价止损单'],
    [/\bstage_first_entry_hint\b/g, '首次入场提示'],
    [/\bOOS\b/g, '样本外'],
    [/\bfirst_break_prep\b/g, '15m 首破预备预警'],
    [/\bretest_ready\b/g, '回踩颈线可入'],
  ];
  function plain(s) {
    let t = String(s ?? '');
    for (const [re, cn] of PLAIN_CN) t = t.replace(re, cn);
    return t;
  }
  // 未成交就结束的官方终态：不算成功，前台单独标「未入场结束」
  const NO_ENTRY_RE = /missed_reached_fib10|invalidated_before_valid_break|already_realized/;
  function isNoEntry(c) {
    return c.ledger_type === 'official_oos' && c.r_multiple == null &&
      NO_ENTRY_RE.test(String(c.title || '') + ' ' + String(c.summary || ''));
  }
  function dispId(id) { return String(id || '').replace(/^OOS_/, '样本外_'); }
  function catBadgeHtml(c) {
    if (isNoEntry(c)) return '<span class="tag cat-noentry" title="信号未入场即结束，不计入成功">未入场结束</span>';
    return '<span class="tag cat-' + c.category + '">' + CAT_LABELS[c.category] + '</span>';
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function fmtPrice(v) {
    if (!isFinite(v) || v <= 0) return '-';
    if (v >= 1000) return v.toFixed(2);
    if (v >= 10) return v.toFixed(3);
    if (v >= 1) return v.toFixed(4);
    if (v >= 0.01) return v.toFixed(5);
    if (v >= 0.0001) return v.toFixed(6);
    return v.toFixed(8);
  }

  async function init() {
    const [lRes, rRes, pRes, aRes, sRes] = await Promise.all([
      fetch('./data/review_ledger.json'),
      fetch('./data/lesson_rules.json'),
      fetch('./data/periodic_summaries.json'),
      fetch('./data/avoided_traps.json').catch(() => null),
      fetch('./data/active_signals.json').catch(() => null),
    ]);
    ledgerData = await lRes.json();
    rulesData = await rRes.json();
    periodicData = await pRes.json();
    try {
      avoidedData = aRes && aRes.ok ? await aRes.json() : { items: [] };
    } catch (_) {
      avoidedData = { items: [] };
    }
    try {
      activeSignalsData = sRes && sRes.ok ? await sRes.json() : { signals: [] };
    } catch (_) {
      activeSignalsData = { signals: [] };
    }
    document.getElementById('toggleClusterFold').checked = state.foldClusters;
    initCalcPresets();

    ruleMap = {};
    for (const r of rulesData.rules) ruleMap[r.tag] = r;

    if (!Array.isArray(state.pinnedTags)) {
      state.pinnedTags = rulesData.rules.filter((r) => r.status === 'red').map((r) => r.tag);
      savePinned();
    }

    document.getElementById('headerMeta').textContent =
      `共 ${ledgerData.cases.length} 组脱敏图文案例 · 更新于 ${ledgerData.updated_at_bj}`;

    populateTagSelect();
    bindEvents();
    bindV22Events();
    renderAll();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function populateTagSelect() {
    const sel = document.getElementById('filterTag');
    sel.innerHTML = '<option value="all">全部错误标签</option>' +
      rulesData.rules.map((r) => `<option value="${r.tag}">${esc(r.name)} (${r.count})</option>`).join('');
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tab));
  }

  function bindEvents() {
    document.getElementById('mainTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (btn) switchTab(btn.dataset.tab);
    });

    document.getElementById('radarGroupFilter').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill');
      if (!btn) return;
      state.radarGroup = btn.dataset.group;
      document.querySelectorAll('#radarGroupFilter .pill').forEach((b) => b.classList.toggle('active', b === btn));
      renderRadar();
    });

    document.getElementById('catPills').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill');
      if (!btn) return;
      state.cat = btn.dataset.cat;
      renderCases();
    });

    ['filterLedger', 'filterTf', 'filterSide', 'filterTag'].forEach((id) => {
      document.getElementById(id).addEventListener('change', (e) => {
        const key = { filterLedger: 'ledger', filterTf: 'tf', filterSide: 'side', filterTag: 'tag' }[id];
        state[key] = e.target.value;
        state.periodFilter = null;
        renderCases();
      });
    });

    document.getElementById('toggleClusterFold').addEventListener('change', (e) => {
      state.foldClusters = e.target.checked;
      localStorage.setItem('hs_fold_clusters_v21', state.foldClusters ? '1' : '0');
      renderCases();
    });
    document.getElementById('btnResetRedCheck').addEventListener('click', () => {
      state.redChecks = {};
      localStorage.setItem('hs_redcheck_v21', '{}');
      renderRedChecklist();
    });

    document.getElementById('filterSearch').addEventListener('input', (e) => {
      state.search = e.target.value.trim().toLowerCase();
      renderCases();
    });

    document.getElementById('btnResetFilters').addEventListener('click', () => {
      state.cat = 'all'; state.ledger = 'all'; state.tf = 'all'; state.side = 'all';
      state.tag = 'all'; state.search = ''; state.periodFilter = null;
      document.getElementById('filterLedger').value = 'all';
      document.getElementById('filterTf').value = 'all';
      document.getElementById('filterSide').value = 'all';
      document.getElementById('filterTag').value = 'all';
      document.getElementById('filterSearch').value = '';
      renderCases();
    });

    document.getElementById('periodicModeToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill');
      if (!btn) return;
      state.periodicMode = btn.dataset.mode;
      document.querySelectorAll('#periodicModeToggle .pill').forEach((b) => b.classList.toggle('active', b === btn));
      renderPeriodic();
    });

    // Calculator inputs
    ['cSide', 'cRisk', 'cEntry', 'cStop', 'cFee', 'cMult', 'cTp1', 'cTp2', 'cPriceEx',
     'sBnStep', 'sBnMinNotional', 'sOkxCtVal', 'sOkxLot', 'sBnSym', 'sOkxSym'].forEach((id) => {
      document.getElementById(id).addEventListener('input', renderCalc);
    });
    document.getElementById('cPreset').addEventListener('change', (e) => {
      applyPreset(e.target.value);
      renderCalc();
    });
    document.getElementById('cPriceEx').addEventListener('change', () => {
      // 切换报价交易所时清空价格，避免把币安 1000× 报价误当欧易单币价
      ['cEntry', 'cStop', 'cTp1', 'cTp2'].forEach((id) => { document.getElementById(id).value = ''; });
      renderCalc();
    });

    document.getElementById('btnCheckAll').addEventListener('click', () => {
      state.pinnedTags.forEach((t) => { state.checkedTags[t] = true; });
      saveChecked();
      renderChecklist();
    });
    document.getElementById('btnResetChecks').addEventListener('click', () => {
      state.checkedTags = {};
      saveChecked();
      renderChecklist();
    });
    document.getElementById('btnCopyPlan').addEventListener('click', copyCalcPlan);

    // Lightbox events
    document.getElementById('lbClose').addEventListener('click', closeLightbox);
    document.getElementById('lbPrev').addEventListener('click', () => stepLightbox(-1));
    document.getElementById('lbNext').addEventListener('click', () => stepLightbox(1));
    document.getElementById('lightbox').addEventListener('click', (e) => {
      if (e.target.id === 'lightbox') closeLightbox();
    });
    document.addEventListener('keydown', (e) => {
      if (document.getElementById('lightbox').classList.contains('hidden')) return;
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowLeft') stepLightbox(-1);
      if (e.key === 'ArrowRight') stepLightbox(1);
    });
  }

  function renderAll() {
    renderRedChecklist();
    renderAvoided();
    renderRadar();
    renderCases();
    renderPeriodic();
    renderChecklist();
    renderCalc();
    renderActiveSignals();
    renderTrial();
    renderEvalAccuracy();
  }


  /* ===== v2.1: 开仓前 30 秒红灯必检清单 + 7 天复发 ===== */
  function redCheckRules() {
    return rulesData.rules.filter((r) => r.status === 'red' || (r.hits_7d || 0) >= 2);
  }

  function renderRedChecklist() {
    const list = redCheckRules();
    const box = document.getElementById('redCheckList');
    const card = document.getElementById('redCheckCard');
    const done = list.filter((r) => state.redChecks[r.tag]).length;
    document.getElementById('redCheckProgress').textContent = list.length ? '已勾 ' + done + ' / ' + list.length : '';
    if (!list.length) {
      box.innerHTML = '<div class="muted-note">当前无红灯项，也无近 7 天复发 ≥2 次的错因。</div>';
    } else {
      box.innerHTML = list.map((r) => {
        const ck = !!state.redChecks[r.tag];
        const why = [r.status === 'red' ? '红灯' : '', (r.hits_7d || 0) >= 2 ? '近7天复发 ' + r.hits_7d + ' 次' : '']
          .filter(Boolean).join(' · ');
        return '<label class="chk-item ' + (ck ? 'done' : '') + '">' +
          '<input type="checkbox" data-redchk="' + r.tag + '" ' + (ck ? 'checked' : '') + ' />' +
          '<div><strong>[' + esc(r.name) + ']</strong> ' + esc(plain(r.checklist_prompt)) +
          '<span class="chk-meta"><span class="st-' + r.status + '">' + esc(why) + '</span> · 累计 ' + r.count +
          ' 次 · 最近 ' + esc(r.last_seen || '无') + '</span></div></label>';
      }).join('');
    }
    const allPass = list.length > 0 && done === list.length;
    document.getElementById('redCheckPass').classList.toggle('hidden', !allPass);
    card.classList.toggle('all-pass', allPass);
    box.querySelectorAll('[data-redchk]').forEach((inp) => {
      inp.addEventListener('change', () => {
        state.redChecks[inp.dataset.redchk] = inp.checked;
        localStorage.setItem('hs_redcheck_v21', JSON.stringify(state.redChecks));
        renderRedChecklist();
      });
    });

    const rec = rulesData.rules.filter((r) => (r.hits_7d || 0) >= 1).sort((a, b) => b.hits_7d - a.hits_7d);
    const total7 = rec.reduce((s, r) => s + r.hits_7d, 0);
    document.getElementById('recur7d').innerHTML =
      '<div><strong>📅 近 7 天复发提示：</strong>' + (rec.length ? rec.length + ' 项错因共复发 ' + total7 + ' 次' : '近 7 天无错因复发') +
      (rec.some((r) => r.hits_7d >= 2) ? '；<span class="c-red">复发 ≥2 次的项已自动列入上方必检</span>' : '') + '</div>' +
      '<div class="case-badges">' + rec.map((r) =>
        '<span class="tag err-tag" data-recur-tag="' + r.tag + '">' + (r.hits_7d >= 2 ? '🔴' : '🟠') + ' ' + esc(r.name) + ' ×' + r.hits_7d + '</span>').join('') + '</div>';
    document.querySelectorAll('#recur7d [data-recur-tag]').forEach((el) => {
      el.addEventListener('click', () => jumpToTag(el.dataset.recurTag));
    });
  }

  function jumpToTag(tag) {
    state.tag = tag;
    state.cat = 'all';
    state.periodFilter = null;
    document.getElementById('filterTag').value = tag;
    switchTab('cases');
    renderCases();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ===== v2.1: 避坑正向统计 ===== */
  const VF_LABELS = {
    verified_avoided: '✅ 核实成功避坑',
    not_avoided: '🟥 线上记录显示未拦下',
    rule_adopted_only: '🟡 规则已落地 · 暂无实际避坑记录',
    unverified: '🟡 待核实',
  };

  function within7d(dateStr, latest) {
    const diff = (latest - new Date(dateStr + 'T00:00:00Z')) / 86400000;
    return diff <= 7 && diff >= 0;
  }

  function renderAvoided() {
    const items = (avoidedData && avoidedData.items) || [];
    const dates = ledgerData.cases.map((c) => c.date).concat(items.map((i) => i.date)).sort();
    const latest = new Date((dates[dates.length - 1] || new Date().toISOString().slice(0, 10)) + 'T00:00:00Z');
    const redRules = rulesData.rules.filter((r) => r.status === 'red');
    const redRecur7 = redRules.reduce((s, r) => s + (r.hits_7d || 0), 0);
    const allRecur7 = rulesData.rules.reduce((s, r) => s + (r.hits_7d || 0), 0);
    const recent = items.filter((i) => within7d(i.date, latest));
    const verified = recent.filter((i) => i.verification === 'verified_avoided').length;
    document.getElementById('avoidStats').innerHTML =
      '<div class="calc-kpi"><span>近 7 天红灯错因复发</span><strong class="c-red">' + redRecur7 + ' 次</strong><span>' + redRules.length + ' 项红灯</span></div>' +
      '<div class="calc-kpi"><span>近 7 天全部错因复发</span><strong>' + allRecur7 + ' 次</strong></div>' +
      '<div class="calc-kpi"><span>近 7 天已记录成功避坑</span><strong class="c-green">' + verified + ' 次</strong><span>仅计核实记录</span></div>' +
      '<div class="calc-kpi"><span>近 7 天避坑记录条数</span><strong>' + recent.length + ' 条</strong><span>含未拦下 / 待核实</span></div>';
    const box = document.getElementById('avoidList');
    if (!items.length) {
      box.innerHTML = '<div class="muted-note">暂无避坑记录。</div>';
      return;
    }
    box.innerHTML = items.map((it) =>
      '<div class="avoid-item"><div class="avoid-head">' +
      '<span class="tag vf-' + esc(it.verification) + '">' + (VF_LABELS[it.verification] || esc(it.verification)) + '</span>' +
      '<span class="tag">' + esc(it.date) + ' · ' + esc(it.symbol) + ' · ' + esc(it.tf) + ' · ' + esc(it.side) + '</span>' +
      '<span class="tag err-tag" data-avoid-tag="' + esc(it.related_tag) + '">#' + esc((ruleMap[it.related_tag] && ruleMap[it.related_tag].name) || it.related_tag) + '</span>' +
      '</div><strong>' + esc(plain(it.title)) + '</strong><p>' + esc(plain(it.summary)) + '</p>' +
      (it.evidence ? '<details><summary>核对依据</summary>' + esc(plain(it.evidence)) + '</details>' : '') +
      '</div>').join('');
    box.querySelectorAll('[data-avoid-tag]').forEach((el) => {
      el.addEventListener('click', () => jumpToTag(el.dataset.avoidTag));
    });
  }

  /* ===== TAB 1: RADAR ===== */
  function renderRadar() {
    const rules = rulesData.rules;
    const redCount = rules.filter((r) => r.status === 'red').length;
    const yelCount = rules.filter((r) => r.status === 'yellow').length;
    const grnCount = rules.filter((r) => r.status === 'green').length;
    document.getElementById('radarKpis').innerHTML = `
      <div class="kpi"><div class="kpi-label">🔴 红灯复发中</div><div class="kpi-val c-red">${redCount}</div><div class="kpi-sub">近10单出现或7天≥2次</div></div>
      <div class="kpi"><div class="kpi-label">🟡 黄灯硬门验证中</div><div class="kpi-val c-yellow">${yelCount}</div><div class="kpi-sub">连续10–19单零复发</div></div>
      <div class="kpi"><div class="kpi-label">🟢 绿灯已改正</div><div class="kpi-val c-green">${grnCount}</div><div class="kpi-sub">连续≥20单零复发</div></div>
      <div class="kpi"><div class="kpi-label">✅ 已挂开单核对条</div><div class="kpi-val c-accent">${state.pinnedTags.length}</div><div class="kpi-sub">同步至「抄单与核对」页</div></div>
    `;

    const list = rules.filter((r) => state.radarGroup === 'all' || r.group === state.radarGroup);
    const grid = document.getElementById('radarGrid');
    grid.innerHTML = list.map((r) => {
      const pct = Math.min(100, Math.round((r.zero_recurrence_streak / 20) * 100));
      const barColor = r.status === 'red' ? 'var(--red)' : r.status === 'yellow' ? 'var(--yellow)' : 'var(--green)';
      const isPinned = state.pinnedTags.includes(r.tag);
      return `
        <article class="radar-card status-${r.status}">
          <div class="rc-head">
            <div>
              <h3 class="rc-title">${esc(r.name)}</h3>
              <span class="rc-group">${r.group === 'pattern' ? '形态结构红线' : '风控执行红线'}</span>
            </div>
            <span class="status-badge ${r.status}">${STATUS_LABELS[r.status]}</span>
          </div>
          <p class="rc-desc">${esc(r.description)}</p>
          <div class="rc-metrics">
            <div><span>累计触发</span><b>${r.count} 次</b></div>
            <div><span>最近发生</span><b>${r.last_seen || '无'}</b></div>
            <div><span>连零复发</span><b>${r.zero_recurrence_streak} / 20</b></div>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%;background:${barColor}"></div></div>
          <div class="rc-guard">封堵状态：<strong>${esc(r.guard_status)}</strong>（${esc(plain(r.pr_ref))}）</div>
          <div class="rc-actions">
            <button class="btn-sm" data-jump-tag="${r.tag}">查看关联案例 (${r.count})</button>
            <button class="btn-sm ${isPinned ? 'checked' : ''}" data-pin-tag="${r.tag}">
              ${isPinned ? '✓ 已挂入开单核对' : '+ 加入开单核对'}
            </button>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-jump-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tag = btn.dataset.jumpTag;
        state.cat = 'all';
        state.periodFilter = null;
        document.getElementById('filterTag').value = state.tag;
        switchTab('cases');
        renderCases();
      });
    });
    grid.querySelectorAll('[data-pin-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.pinTag;
        if (state.pinnedTags.includes(tag)) {
          state.pinnedTags = state.pinnedTags.filter((t) => t !== tag);
        } else {
          state.pinnedTags.push(tag);
        }
        savePinned();
        renderRadar();
        renderChecklist();
      });
    });
  }

  /* ===== TAB 2: CASES ===== */
  function renderCases() {
    const all = ledgerData.cases;
    const cAll = all.length;
    const cGood = all.filter((c) => c.category === 'good_practice').length;
    const cNo = all.filter((c) => isNoEntry(c)).length;
    const cImp = all.filter((c) => c.category === 'good_imperfect' && !isNoEntry(c)).length;
    const cFail = all.filter((c) => c.category === 'failure_lesson').length;

    document.getElementById('catPills').innerHTML = `
      <button class="pill ${state.cat === 'all' ? 'active' : ''}" data-cat="all">全部 (${cAll})</button>
      <button class="pill cat-good ${state.cat === 'good_practice' ? 'active' : ''}" data-cat="good_practice">01 成功经验 (${cGood})</button>
      <button class="pill cat-imp ${state.cat === 'good_imperfect' ? 'active' : ''}" data-cat="good_imperfect">02 成功未最大化 (${cImp})</button>
      ${cNo ? `<button class="pill cat-no ${state.cat === 'no_entry' ? 'active' : ''}" data-cat="no_entry">未入场结束 (${cNo})</button>` : ''}
      <button class="pill cat-fail ${state.cat === 'failure_lesson' ? 'active' : ''}" data-cat="failure_lesson">03 失败教训 (${cFail})</button>
    `;

    const filtered = all.filter((c) => {
      if (state.cat === 'no_entry') { if (!isNoEntry(c)) return false; }
      else if (state.cat === 'good_imperfect') { if (c.category !== 'good_imperfect' || isNoEntry(c)) return false; }
      else if (state.cat !== 'all' && c.category !== state.cat) return false;
      if (state.ledger !== 'all' && c.ledger_type !== state.ledger) return false;
      if (state.tf !== 'all' && c.tf !== state.tf) return false;
      if (state.side !== 'all' && c.side !== state.side) return false;
      if (state.tag !== 'all' && !c.error_tags.includes(state.tag)) return false;
      if (state.periodFilter) {
        if (state.periodFilter.type === 'week' && c.iso_week !== state.periodFilter.id) return false;
        if (state.periodFilter.type === 'month' && c.month !== state.periodFilter.id) return false;
      }
      if (state.search) {
        const hay = `${c.case_id} ${c.symbol} ${c.title} ${c.summary} ${c.absorbed}`.toLowerCase();
        if (!hay.includes(state.search)) return false;
      }
      return true;
    });

    const periodNote = state.periodFilter ? ' · 时段限定：' + state.periodFilter.id : '';
    const tagNote = state.tag !== 'all' ? ' · 缺陷/错因：' + ((ruleMap[state.tag] && ruleMap[state.tag].name) || state.tag) : '';
    document.getElementById('casesMeta').textContent = '当前匹配 ' + filtered.length + ' / ' + all.length + ' 组案例' + periodNote + tagNote
      + (state.foldClusters ? ' · 同批簇折叠已开启' : '');

    renderDefectChips(all);

    const grid = document.getElementById('casesGrid');
    if (!filtered.length) {
      grid.innerHTML = '<div class="card">暂无匹配案例，请调整筛选条件。</div>';
      return;
    }

    if (state.foldClusters) {
      grid.innerHTML = buildClusterFoldedHtml(filtered);
    } else {
      grid.innerHTML = filtered.map(caseCardHtml).join('');
    }
    bindCaseGridEvents(grid);
  }

  function caseCardHtml(c) {
    const thumb = c.images && c.images.length ? './' + c.images[0] : '';
    const sva = c.script_vs_actual || {};
    const errBadges = (c.error_tags || []).map((t) =>
      '<span class="tag err-tag" data-filter-tag="' + t + '">#' + esc((ruleMap[t] && ruleMap[t].name) || t) + '</span>'
    ).join('');
    return '<article class="case-card">' +
      (thumb ? '<div class="case-thumb-wrap" data-open-lb="' + c.case_id + '">' +
        '<img class="case-thumb" src="' + thumb + '" alt="' + esc(plain(c.title)) + '" loading="lazy" />' +
        (c.images.length > 1 ? '<span class="img-count-badge">共 ' + c.images.length + ' 张 · 点击全屏</span>' : '<span class="img-count-badge">点击全屏看图</span>') +
        '</div>' : '') +
      '<div class="case-body"><div class="case-badges">' +
      catBadgeHtml(c) +
      '<span class="tag ledger-' + c.ledger_type + '">' + LEDGER_LABELS[c.ledger_type] + '</span>' +
      '<span class="tag">' + esc(c.tf) + ' · ' + esc(c.side) + '</span>' +
      (c.r_multiple ? '<span class="tag">' + esc(c.r_multiple) + '</span>' : '') +
      (c.cluster_id ? '<span class="tag">同批簇</span>' : '') +
      (c.return_pct && c.return_pct !== '未记录' ? '<span class="tag">收益率 ' + esc(c.return_pct) + '</span>' : '') +
      '</div>' +
      '<h3 class="case-title">[' + esc(dispId(c.case_id)) + '] ' + esc(c.symbol) + ' · ' + esc(plain(c.title)) + '</h3>' +
      '<div class="case-meta-line"><span>📅 ' + esc(c.date) + ' (' + esc(c.iso_week) + ')</span></div>' +
      (errBadges ? '<div class="case-badges">' + errBadges + '</div>' : '') +
      '<p class="case-summary">' + esc(plain(c.summary)) + '</p>' +
      '<details class="sva-box"><summary>📋 官方剧本 vs 实际路径（5 行对照）</summary>' +
      '<table class="sva-table">' +
      '<tr><td>入场价</td><td>' + esc(plain(sva.entry || '-')) + '</td></tr>' +
      '<tr><td>仓位/容亏</td><td>' + esc(plain(sva.sizing || '-')) + '</td></tr>' +
      '<tr><td>止损/移损</td><td>' + esc(plain(sva.sl_move || '-')) + '</td></tr>' +
      '<tr><td>50/30/20</td><td>' + esc(plain(sva.tp_split || '-')) + '</td></tr>' +
      '<tr><td>撤单双清</td><td>' + esc(plain(sva.cleanup || '-')) + '</td></tr>' +
      '</table></details>' +
      '<div class="case-absorbed">✅ ' + esc(plain(c.absorbed)) + '</div>' +
      '</div></article>';
  }

  function bindCaseGridEvents(grid) {
    grid.querySelectorAll('[data-open-lb]').forEach((el) => {
      el.addEventListener('click', () => {
        const c = ledgerData.cases.find((x) => x.case_id === el.dataset.openLb);
        if (c && c.images.length) openLightbox(c.images, '[' + dispId(c.case_id) + '] ' + c.symbol + ' · ' + plain(c.title), 0);
      });
    });
    grid.querySelectorAll('[data-filter-tag]').forEach((el) => {
      el.addEventListener('click', () => {
        state.tag = el.dataset.filterTag;
        document.getElementById('filterTag').value = state.tag;
        renderCases();
      });
    });
    grid.querySelectorAll('[data-cluster-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.clusterToggle;
        state.expandedClusters[k] = !state.expandedClusters[k];
        renderCases();
      });
    });
  }

  /* ===== v2.1: 形态缺陷/错因一键筛选 chips ===== */
  function renderDefectChips(all) {
    const box = document.getElementById('defectChips');
    const counts = {};
    for (const c of all) for (const t of c.error_tags || []) counts[t] = (counts[t] || 0) + 1;
    const rules = rulesData.rules.filter((r) => counts[r.tag]);
    box.innerHTML = '<span class="muted-note" style="margin:0">缺陷/错因一键筛选：</span>' +
      '<button class="chip st-green ' + (state.tag === 'all' ? 'active' : '') + '" data-chip-tag="all">全部</button>' +
      rules.map((r) => '<button class="chip st-' + r.status + ' ' + (state.tag === r.tag ? 'active' : '') +
        '" data-chip-tag="' + r.tag + '">#' + esc(r.name) + ' ×' + counts[r.tag] + '</button>').join('');
    box.querySelectorAll('[data-chip-tag]').forEach((b) => {
      b.addEventListener('click', () => {
        state.tag = b.dataset.chipTag;
        document.getElementById('filterTag').value = state.tag;
        renderCases();
      });
    });
  }

  /* ===== v2.1: 同日同向同批簇折叠 ===== */
  function dirKey(side) {
    const s = String(side || '');
    if (s.includes('做空')) return 'short';
    if (s.includes('做多')) return 'long';
    return s;
  }
  function dirLabel(k) {
    return k === 'short' ? '做空' : k === 'long' ? '做多' : k;
  }

  function buildClusterFoldedHtml(filtered) {
    const groups = {};
    const order = [];
    for (const c of filtered) {
      const k = c.date + '|' + dirKey(c.side);
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(c);
    }
    const out = [];
    for (const k of order) {
      const items = groups[k];
      const clusterMarked = items.some((c) => c.cluster_id || (c.error_tags || []).includes('counter_trend_cluster'));
      const isCluster = items.length >= 2 && (clusterMarked || items.length >= 3);
      if (!isCluster) {
        items.forEach((c) => out.push(caseCardHtml(c)));
        continue;
      }
      const [date, dk] = k.split('|');
      const expanded = !!state.expandedClusters[k];
      const fails = items.filter((c) => c.category === 'failure_lesson').length;
      const thumbs = items.filter((c) => c.images && c.images.length).map((c) =>
        '<img src="./' + c.images[0] + '" alt="' + esc(c.symbol) + '" data-open-lb="' + c.case_id + '" loading="lazy" />').join('');
      out.push('<section class="cluster-card">' +
        '<div class="cluster-head"><div><h3>🧩 同批簇 · ' + esc(date) + ' · ' + esc(dirLabel(dk)) + ' · ' + items.length + ' 笔</h3>' +
        '<span class="muted-note">' + items.map((c) => esc(c.symbol.split(' ')[0])).join(' / ') + (fails ? ' · 失败教训 ' + fails + ' 笔' : '') + '</span></div>' +
        '<button class="btn-sm" data-cluster-toggle="' + esc(k) + '">' + (expanded ? '收起 ▴' : '展开 ' + items.length + ' 笔 ▾') + '</button></div>' +
        (expanded ? '<div class="cluster-body">' + items.map(caseCardHtml).join('') + '</div>'
                  : '<div class="cluster-thumbs">' + thumbs + '</div>') +
        '</section>');
    }
    return out.join('');
  }

  /* ===== TAB 3: WEEKLY / MONTHLY PERIODIC ===== */
  function renderPeriodic() {
    const all = ledgerData.cases;
    const oosCases = all.filter((c) => c.ledger_type === 'official_oos');
    const oosTarget = ledgerData.oos_target || 50;
    const oosPct = Math.min(100, Math.round((oosCases.length / oosTarget) * 100));
    const cGood = all.filter((c) => c.category === 'good_practice').length;
    const cNo = all.filter((c) => isNoEntry(c)).length;
    const cImp = all.filter((c) => c.category === 'good_imperfect' && !isNoEntry(c)).length;
    const cFail = all.filter((c) => c.category === 'failure_lesson').length;
    const oosEntered = oosCases.filter((c) => !isNoEntry(c)).length;

    document.getElementById('oosOverview').innerHTML = `
      <div class="oos-head">
        <div>
          <h2 style="margin:0;font-size:16px">📈 样本积累总览 · 官方样本外进度</h2>
          <p class="muted-note" style="margin:4px 0 0">总计 ${all.length} 组案例（成功 ${cGood} · 未最大化 ${cImp} · 未入场结束 ${cNo} · 失败教训 ${cFail}）｜实盘副账与历史截图硬隔离，绝不混入官方样本外统计</p>
        </div>
        <div style="font-size:14px;font-weight:700;color:var(--accent)">官方主账（样本外）：${oosCases.length} / ${oosTarget} 单（${oosPct}%）· 其中实际走出交易路径 ${oosEntered} 单，未入场结束 ${oosCases.length - oosEntered} 单</div>
      </div>
      <div class="oos-bar-wrap">
        <div class="progress-track" style="height:10px"><div class="progress-fill" style="width:${oosPct}%;background:var(--accent)"></div></div>
      </div>
      <div class="cat-ratio-bar" title="成功 / 未最大化 / 失败教训 占比">
        <div style="width:${(cGood/all.length)*100}%;background:var(--green)"></div>
        <div style="width:${(cImp/all.length)*100}%;background:var(--yellow)"></div>
        <div style="width:${(cNo/all.length)*100}%;background:#94a3b8"></div>
        <div style="width:${(cFail/all.length)*100}%;background:var(--red)"></div>
      </div>
    `;

    const mode = state.periodicMode; // 'weekly' | 'monthly'
    const keyField = mode === 'weekly' ? 'iso_week' : 'month';
    const summaryMap = periodicData[mode] || {};

    const groups = {};
    for (const c of all) {
      const k = c[keyField];
      if (!groups[k]) groups[k] = [];
      groups[k].push(c);
    }
    const keys = Object.keys(groups).sort().reverse();
    const greenClosed = rulesData.rules.filter((r) => r.status === 'green').length;

    document.getElementById('periodicList').innerHTML = keys.map((k) => {
      const items = groups[k];
      const g = items.filter((x) => x.category === 'good_practice').length;
      const imp = items.filter((x) => x.category === 'good_imperfect' && !isNoEntry(x)).length;
      const noEnt = items.filter((x) => isNoEntry(x)).length;
      const f = items.filter((x) => x.category === 'failure_lesson').length;

      const tagFreq = {};
      for (const x of items) {
        for (const t of x.error_tags || []) tagFreq[t] = (tagFreq[t] || 0) + 1;
      }
      const topTags = Object.entries(tagFreq).sort((a, b) => b[1] - a[1]).slice(0, 3);
      const sum = summaryMap[k];

      return `
        <article class="period-card">
          <div class="period-head">
            <div>
              <h3 style="margin:0;font-size:16px">${esc(sum?.label || k)}</h3>
              <span class="muted-note">标识：${esc(k)} · 新增 ${items.length} 组案例 · 当前全局绿灯闭环 ${greenClosed} 项</span>
            </div>
            <div class="period-stats">
              <span class="tag cat-good_practice">成功 ${g}</span>
              <span class="tag cat-good_imperfect">未最大化 ${imp}</span>
              ${noEnt ? `<span class="tag cat-noentry">未入场结束 ${noEnt}</span>` : ''}
              <span class="tag cat-failure_lesson">失败 ${f}</span>
              <button class="btn-sm" data-view-period="${k}">查看本${mode === 'weekly' ? '周' : '月'}案例</button>
            </div>
          </div>
          <div class="case-badges" style="margin-bottom:12px">
            <span class="muted-note" style="margin:0">高频错误 Top 3：</span>
            ${topTags.length ? topTags.map(([t, n]) => `<span class="tag err-tag">#${esc(ruleMap[t]?.name || t)} ×${n}</span>`).join('') : '<span class="tag">无违规错误记录</span>'}
          </div>
          ${sum ? `
            <div class="period-grid">
              <div class="period-block"><h4>🔴 最大教训</h4><p style="margin:0">${esc(plain(sum.biggest_lesson))}</p></div>
              <div class="period-block"><h4>🟢 最值钱经验</h4><p style="margin:0">${esc(plain(sum.most_valuable_practice))}</p></div>
              <div class="period-block"><h4>🛡️ 已落地硬门与规则</h4><ul>${(sum.guards_shipped || []).map((x) => `<li>${esc(plain(x))}</li>`).join('')}</ul></div>
              <div class="period-block"><h4>🎯 下阶段盯防重点</h4><p style="margin:0">${esc(plain(sum.next_focus))}</p></div>
            </div>
          ` : '<p class="muted-note">该时段暂未写入人工复盘总结卡，上方数据由账本自动统计生成。</p>'}
        </article>
      `;
    }).join('');

    document.querySelectorAll('[data-view-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.periodFilter = { type: mode === 'weekly' ? 'week' : 'month', id: btn.dataset.viewPeriod };
        state.cat = 'all';
        switchTab('cases');
        renderCases();
      });
    });
  }

  /* ===== TAB 4: CHECKLIST & CALCULATOR ===== */
  function renderChecklist() {
    const box = document.getElementById('preTradeChecklist');
    if (!state.pinnedTags.length) {
      box.innerHTML = '<div class="muted-note">尚未勾选红线项，请前往「犯错雷达」页勾选高频错。</div>';
      return;
    }
    box.innerHTML = state.pinnedTags.map((tag) => {
      const r = ruleMap[tag];
      if (!r) return '';
      const done = !!state.checkedTags[tag];
      return `
        <label class="chk-item ${done ? 'done' : ''}">
          <input type="checkbox" data-chk-tag="${tag}" ${done ? 'checked' : ''} />
          <div>
            <strong>[${esc(r.name)}]</strong> ${esc(plain(r.checklist_prompt))}
          </div>
        </label>
      `;
    }).join('');

    box.querySelectorAll('[data-chk-tag]').forEach((inp) => {
      inp.addEventListener('change', () => {
        state.checkedTags[inp.dataset.chkTag] = inp.checked;
        saveChecked();
        renderChecklist();
      });
    });
  }

  /* ===== TAB 4: 跨所零心算抄单器 v2.1 ===== */
  // 规格来源：2026-12-22 币安 U 本位 exchangeInfo 缓存 与 欧易 public/instruments（SWAP）。可在页面手动修改。
  const SPEC_PRESETS = [
    { id: 'ENAUSDT', bn: 'ENAUSDT', okx: 'ENA-USDT-SWAP', bnStep: 1, bnMinNotional: 5, ctVal: 10, lotSz: 1, mult: 1 },
    { id: 'BTCUSDT', bn: 'BTCUSDT', okx: 'BTC-USDT-SWAP', bnStep: 0.001, bnMinNotional: 50, ctVal: 0.01, lotSz: 0.01, mult: 1 },
    { id: 'ETHUSDT', bn: 'ETHUSDT', okx: 'ETH-USDT-SWAP', bnStep: 0.001, bnMinNotional: 20, ctVal: 0.1, lotSz: 0.01, mult: 1 },
    { id: 'SOLUSDT', bn: 'SOLUSDT', okx: 'SOL-USDT-SWAP', bnStep: 0.01, bnMinNotional: 5, ctVal: 1, lotSz: 0.01, mult: 1 },
    { id: 'SHIB', bn: '1000SHIBUSDT', okx: 'SHIB-USDT-SWAP', bnStep: 1, bnMinNotional: 5, ctVal: 1000000, lotSz: 0.1, mult: 1000 },
    { id: 'PEPE', bn: '1000PEPEUSDT', okx: 'PEPE-USDT-SWAP', bnStep: 1, bnMinNotional: 5, ctVal: 10000000, lotSz: 0.1, mult: 1000 },
    { id: 'DOGEUSDT', bn: 'DOGEUSDT', okx: 'DOGE-USDT-SWAP', bnStep: 1, bnMinNotional: 5, ctVal: 1000, lotSz: 0.01, mult: 1 },
    { id: 'WIFUSDT', bn: 'WIFUSDT', okx: 'WIF-USDT-SWAP', bnStep: 0.1, bnMinNotional: 5, ctVal: 1, lotSz: 1, mult: 1 },
    { id: 'XLMUSDT', bn: 'XLMUSDT', okx: 'XLM-USDT-SWAP', bnStep: 1, bnMinNotional: 5, ctVal: 100, lotSz: 0.1, mult: 1 },
    { id: 'TAOUSDT', bn: 'TAOUSDT', okx: 'TAO-USDT-SWAP', bnStep: 0.001, bnMinNotional: 5, ctVal: 0.01, lotSz: 1, mult: 1 },
    { id: 'ETCUSDT', bn: 'ETCUSDT', okx: 'ETC-USDT-SWAP', bnStep: 0.01, bnMinNotional: 20, ctVal: 10, lotSz: 0.01, mult: 1 },
  ];

  function initCalcPresets() {
    const sel = document.getElementById('cPreset');
    sel.innerHTML = SPEC_PRESETS.map((p) =>
      '<option value="' + p.id + '">' + esc(p.bn) + ' / ' + esc(p.okx) + (p.mult > 1 ? '（' + p.mult + '× 计价差）' : '') + '</option>'
    ).join('') + '<option value="custom">自定义（手动填规格）</option>';
    applyPreset(SPEC_PRESETS[0].id);
  }

  function applyPreset(id) {
    const p = SPEC_PRESETS.find((x) => x.id === id);
    if (!p) { document.getElementById('specBox').open = true; return; }
    document.getElementById('sBnSym').value = p.bn;
    document.getElementById('sBnStep').value = p.bnStep;
    document.getElementById('sBnMinNotional').value = p.bnMinNotional;
    document.getElementById('sOkxSym').value = p.okx;
    document.getElementById('sOkxCtVal').value = p.ctVal;
    document.getElementById('sOkxLot').value = p.lotSz;
    document.getElementById('cMult').value = String(p.mult);
  }

  function decimalsOf(step) {
    const s = String(step);
    if (s.includes('e-')) return parseInt(s.split('e-')[1], 10);
    const i = s.indexOf('.');
    return i < 0 ? 0 : s.length - i - 1;
  }
  function floorTo(v, step) {
    if (!(step > 0)) return v;
    const n = Math.floor(v / step + 1e-9);
    return Number((n * step).toFixed(Math.min(12, decimalsOf(step))));
  }
  function fmtQty(v, step) {
    if (!isFinite(v)) return '-';
    return v.toFixed(Math.min(8, decimalsOf(step)));
  }

  // 50/30/20 按步长向下取整，余数归 20% 底仓；不足 5 步长降级
  function splitThree(total, step) {
    if (!(total > 0) || !(step > 0)) return null;
    const units = Math.round(total / step);
    if (units < 2) return { mode: 1, units, a: total, b: 0, c: 0 };
    if (units < 5) {
      const a = floorTo(total * 0.5, step) || step;
      return { mode: 2, units, a, b: Number((total - a).toFixed(12)), c: 0 };
    }
    const a = floorTo(total * 0.5, step);
    const b = floorTo(total * 0.3, step);
    const c = Number((total - a - b).toFixed(12));
    return { mode: 3, units, a, b, c };
  }

  const LEV_CAP = 125;

  function calcInputProblem() {
    const side = document.getElementById('cSide').value;
    const isShort = side === 'short';
    const raw = (id) => document.getElementById(id).value.trim();
    const num = (id) => { const v = parseFloat(raw(id)); return isFinite(v) ? v : null; };
    const entry = num('cEntry'), stop = num('cStop'), risk = num('cRisk');
    const exTxt = document.getElementById('cPriceEx').value === 'okx' ? '欧易' : '币安';
    const probs = [];
    if (raw('cEntry') === '') probs.push('请填写入场价（按' + exTxt + '报价）');
    else if (!(entry > 0)) probs.push('入场价必须大于 0');
    if (raw('cStop') === '') probs.push('请填写官方止损价');
    else if (!(stop > 0)) probs.push('止损价必须大于 0');
    if (raw('cRisk') !== '' && !(risk > 0)) probs.push('单笔最大可亏必须大于 0');
    if (entry > 0 && stop > 0) {
      if (isShort && stop <= entry) probs.push('做空时止损价必须高于入场价（现在止损 ' + fmtPrice(stop) + ' ≤ 入场 ' + fmtPrice(entry) + '），请检查方向或是否填反');
      if (!isShort && stop >= entry) probs.push('做多时止损价必须低于入场价（现在止损 ' + fmtPrice(stop) + ' ≥ 入场 ' + fmtPrice(entry) + '），请检查方向或是否填反');
    }
    return probs;
  }

  function computeCalc() {
    const side = document.getElementById('cSide').value;
    const risk = parseFloat(document.getElementById('cRisk').value) || 0;
    const inEntry = parseFloat(document.getElementById('cEntry').value) || 0;
    const inStop = parseFloat(document.getElementById('cStop').value) || 0;
    const inTp1 = parseFloat(document.getElementById('cTp1').value) || 0;
    const inTp2 = parseFloat(document.getElementById('cTp2').value) || 0;
    const feePct = (parseFloat(document.getElementById('cFee').value) || 0) / 100;
    const mult = parseFloat(document.getElementById('cMult').value) || 1;
    const priceEx = document.getElementById('cPriceEx').value;

    // 统一换算到币安报价口径
    const toBn = priceEx === 'okx' ? mult : 1;
    const entry = inEntry * toBn;
    const stop = inStop * toBn;

    const valid = risk > 0 && entry > 0 && stop > 0 && (
      (side === 'short' && stop > entry) || (side === 'long' && stop < entry)
    );
    if (!valid) return null;

    const slDist = Math.abs(stop - entry);
    const slPct = slDist / entry;
    const effSlPct = slPct + feePct;
    const notional = risk / effSlPct;
    // 1.25× 缓冲最高安全整数杠杆；最低 1x，且不超过常见交易所上限 125x
    const rawSafeLev = Math.max(1, Math.floor(1 / (slPct * 1.25)));
    const maxSafeLev = Math.min(LEV_CAP, rawSafeLev);
    const dir = side === 'short' ? -1 : 1;

    const warn = [];
    let tp1 = entry + dir * slDist * 1.272;
    let tp2 = entry + dir * slDist * 1.618;
    let tp3 = entry + dir * slDist * 2.0;
    if (inTp1 > 0) {
      const v = inTp1 * toBn;
      if ((side === 'short' && v < entry) || (side === 'long' && v > entry)) tp1 = v;
      else warn.push('目标 TP1 不在盈利方向，已改用 1.272 自动值');
    }
    if (inTp2 > 0) {
      const v = inTp2 * toBn;
      if ((side === 'short' && v < entry) || (side === 'long' && v > entry)) tp2 = v;
      else warn.push('目标 TP2 不在盈利方向，已改用 1.618 自动值');
    }
    // TP2（30%）必须比 TP1（50%）更远；自定义 TP1 比自动 TP2 更远时，TP2 顺延到 TP1 之外
    if ((side === 'short' && tp2 >= tp1) || (side === 'long' && tp2 <= tp1)) {
      tp2 = tp1 + dir * slDist * (1.618 - 1.272);
      warn.push('TP1 已比默认 TP2 更远，TP2 已顺延到 TP1 之外（TP1 再延伸 0.346 倍止损距）');
    }
    if ((side === 'short' && tp3 >= tp2) || (side === 'long' && tp3 <= tp2)) {
      tp3 = tp2 + dir * slDist * (2.0 - 1.618);
    }
    // 做空目标价不可能 ≤ 0
    if (side === 'short' && (tp1 <= 0 || tp2 <= 0 || tp3 <= 0)) {
      warn.push('止损距离过大，按比例推算的止盈价 ≤ 0，请核对入场价与止损价');
    }
    // 含费保本：空 entry×(1−费率)，多 entry×(1+费率)；默认费率 0.15%
    const bePrice = entry * (1 + dir * feePct);

    const spec = {
      bnSym: document.getElementById('sBnSym').value.trim() || '币安合约',
      bnStep: parseFloat(document.getElementById('sBnStep').value) || 0,
      bnMinNotional: parseFloat(document.getElementById('sBnMinNotional').value) || 0,
      okxSym: document.getElementById('sOkxSym').value.trim() || '欧易合约',
      ctVal: parseFloat(document.getElementById('sOkxCtVal').value) || 0,
      lotSz: parseFloat(document.getElementById('sOkxLot').value) || 0,
    };
    // 币数量：名义 / 欧易单币价；币安数量单位 = 币数量 / mult（1000SHIB 的 1 单位 = 1000 SHIB）
    const okxUnitPrice = entry / mult;
    const coins = okxUnitPrice > 0 ? notional / okxUnitPrice : 0;
    let bnQty = 0, okxQty = 0;
    if (spec.bnStep > 0) bnQty = floorTo(coins / mult, spec.bnStep);
    if (spec.ctVal > 0 && spec.lotSz > 0) okxQty = floorTo(coins / spec.ctVal, spec.lotSz);
    const bnSplit = splitThree(bnQty, spec.bnStep);
    const okxSplit = splitThree(okxQty, spec.lotSz);
    const bnNotionalReal = bnQty * entry;
    if (rawSafeLev > LEV_CAP) warn.push('按 1.25× 缓冲算出 ' + rawSafeLev + 'x，已按常见上限 ' + LEV_CAP + 'x 封顶；实际请以交易所该合约的最高杠杆为准');
    else if (maxSafeLev > 50) warn.push('算出的安全杠杆较高，部分山寨合约最高只开放 20x–50x，请以交易所该合约上限为准');
    if (spec.bnMinNotional > 0 && bnQty > 0 && bnNotionalReal < spec.bnMinNotional) {
      warn.push('币安数量低于最小名义额 ' + spec.bnMinNotional + ' USDT，建议跳过或调整');
    }
    if (spec.bnStep > 0 && bnQty <= 0) warn.push('按币安步长向下取整后不足 1 个步长，建议跳过');
    if (spec.ctVal > 0 && okxQty <= 0) warn.push('按欧易最小下单步长向下取整后不足 1 步，建议跳过');

    return { side, risk, entry, stop, feePct, mult, slPct, effSlPct, notional, maxSafeLev, tp1, tp2, tp3, bePrice,
      spec, coins, bnQty, okxQty, bnSplit, okxSplit, warn, priceEx };
  }

  function splitText(sp, step, unit) {
    if (!sp) return step > 0 ? '不足 1 个最小步长，建议跳过' : '规格缺失';
    if (sp.mode === 1) return '不足 2 步长 → 不拆分，单段一次离场 ' + fmtQty(sp.a, step) + ' ' + unit;
    if (sp.mode === 2) return '不足 5 步长 → 降级二段：' + fmtQty(sp.a, step) + ' / ' + fmtQty(sp.b, step) + ' ' + unit;
    return fmtQty(sp.a, step) + ' / ' + fmtQty(sp.b, step) + ' / ' + fmtQty(sp.c, step) + ' ' + unit;
  }

  function renderCalc() {
    const out = document.getElementById('calcOutput');
    const r = computeCalc();
    if (!r) {
      const probs = calcInputProblem();
      out.innerHTML = '<div class="eval-error">⚠️ 暂时算不出结果：<ul>' +
        (probs.length ? probs : ['请检查输入']).map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></div>';
      return;
    }
    const m = r.mult;
    const bnUnit = m > 1 ? '币安 ' + m + '× 计价' : '与欧易同计价';
    const px = (v) => fmtPrice(v);
    const po = (v) => fmtPrice(v / m);
    const banner = m > 1
      ? '<div class="unit-banner">⚠️ 计价单位差异：' + esc(r.spec.bnSym) + ' 按 ' + m + '× 单位报价，' + esc(r.spec.okxSym) +
        ' 按单币报价；下表两所价格已分别换算，勿直接照抄另一所数字。</div>'
      : '';
    const s = r.spec;
    out.innerHTML = banner +
      '<div class="calc-kpis">' +
      '<div class="calc-kpi"><span>建议名义仓位</span><strong>' + r.notional.toFixed(2) + ' USDT</strong></div>' +
      '<div class="calc-kpi"><span>1.25× 最高安全整数杠杆</span><strong class="c-accent">' + r.maxSafeLev + 'x</strong></div>' +
      '<div class="calc-kpi"><span>官方止损距（含费）</span><strong>' + (r.slPct * 100).toFixed(2) + '% (' + (r.effSlPct * 100).toFixed(2) + '%)</strong></div>' +
      '<div class="calc-kpi"><span>含费保本止损（±' + (r.feePct * 100).toFixed(2) + '%）</span><strong class="c-green">' + px(r.bePrice) + (m > 1 ? ' / ' + po(r.bePrice) : '') + '</strong></div>' +
      '</div>' +
      '<div class="ex-table-wrap"><table class="ex-table"><thead><tr><th>执行节点</th><th>币安 ' + esc(s.bnSym) + '（' + bnUnit + '）</th><th>欧易 ' + esc(s.okxSym) + '（单币计价）</th><th>操作说明</th></tr></thead><tbody>' +
      '<tr><td>入场参考</td><td>' + px(r.entry) + '</td><td>' + po(r.entry) + '</td><td>贴颈挂单 / 0.50–0.618 分批</td></tr>' +
      '<tr><td class="c-red">官方止损</td><td class="c-red">' + px(r.stop) + '</td><td class="c-red">' + po(r.stop) + '</td><td>强平价内侧的原生市价止损单</td></tr>' +
      '<tr><td class="c-green">TP1 (50%)</td><td>' + px(r.tp1) + '</td><td>' + po(r.tp1) + '</td><td>成交后无空窗推含费保本</td></tr>' +
      '<tr><td class="c-green">TP2 (30%)</td><td>' + px(r.tp2) + '</td><td>' + po(r.tp2) + '</td><td>成交后无空窗推至 TP1 锁正盈</td></tr>' +
      '<tr><td class="c-accent">TP3 (20%) · 2.0H</td><td>' + px(r.tp3) + '</td><td>' + po(r.tp3) + '</td><td>固定上限 + 小周期结构移动止损双轨</td></tr>' +
      '<tr><td>含费保本</td><td>' + px(r.bePrice) + '</td><td>' + po(r.bePrice) + '</td><td>' + (r.side === 'short' ? '空单 = 入场 × ' + (1 - r.feePct).toFixed(4) : '多单 = 入场 × ' + (1 + r.feePct).toFixed(4)) + '</td></tr>' +
      '</tbody></table></div>' +
      '<div class="ex-table-wrap" style="margin-top:10px"><table class="ex-table split-table"><thead><tr><th>50 / 30 / 20 整数拆分</th><th>总量</th><th>TP1 平 50%</th><th>TP2 平 30%</th><th>底仓 20%</th></tr></thead><tbody>' +
      splitRow('币安 ' + s.bnSym, r.bnSplit, r.bnQty, s.bnStep, m > 1 ? '×' + m + '单位' : '币') +
      splitRow('欧易 ' + s.okxSym, r.okxSplit, r.okxQty, s.lotSz, '张') +
      '</tbody></table></div>' +
      '<p class="muted-note" style="margin-top:6px">拆分按最小步长向下取整，余数归 20% 底仓；总量不足 5 步长降级为二段，不足 2 步长不拆分。数量按「单笔最大容亏 ÷（止损距 + 费率）」向下取整。</p>' +
      r.warn.map((w) => '<p class="calc-warn">⚠️ ' + esc(w) + '</p>').join('');
  }

  function splitRow(label, sp, total, step, unit) {
    if (!sp) {
      const missing = !(step > 0);
      return '<tr><td>' + esc(label) + '</td><td colspan="4">' + (missing ? '规格缺失，请在上方填写步长/面值' : '不足 1 个最小步长，建议跳过') + '</td></tr>';
    }
    const note = sp.mode === 3 ? '' : (sp.mode === 2 ? ' <span class="c-yellow">（降级二段）</span>' : ' <span class="c-yellow">（不拆分）</span>');
    return '<tr><td>' + esc(label) + note + '</td><td>' + fmtQty(total, step) + ' ' + unit + '</td>' +
      '<td>' + fmtQty(sp.a, step) + '</td><td>' + (sp.mode >= 2 ? fmtQty(sp.b, step) : '—') + '</td><td>' + (sp.mode === 3 ? fmtQty(sp.c, step) : '—') + '</td></tr>';
  }

  function copyCalcPlan() {
    const r = computeCalc();
    if (!r) return;
    const m = r.mult;
    const s = r.spec;
    const sideTxt = r.side === 'short' ? '头肩顶做空' : '倒头肩做多';
    const lines = [
      '[' + sideTxt + '] 单笔最大容亏 ' + r.risk + ' U | 名义仓位 ' + r.notional.toFixed(2) + ' U | 1.25×安全整数杠杆 ' + r.maxSafeLev + 'x',
      '币安 ' + s.bnSym + (m > 1 ? '（' + m + '×计价）' : '') + '：入场 ' + fmtPrice(r.entry) + ' | 止损 ' + fmtPrice(r.stop) + ' | TP1(50%) ' + fmtPrice(r.tp1) + ' | TP2(30%) ' + fmtPrice(r.tp2) + ' | TP3(20%) ' + fmtPrice(r.tp3) + ' | 含费保本 ' + fmtPrice(r.bePrice),
      '欧易 ' + s.okxSym + '（单币计价）：入场 ' + fmtPrice(r.entry / m) + ' | 止损 ' + fmtPrice(r.stop / m) + ' | TP1(50%) ' + fmtPrice(r.tp1 / m) + ' | TP2(30%) ' + fmtPrice(r.tp2 / m) + ' | TP3(20%) ' + fmtPrice(r.tp3 / m) + ' | 含费保本 ' + fmtPrice(r.bePrice / m),
      '币安拆分 50/30/20：' + splitText(r.bnSplit, s.bnStep, '') + '（总量 ' + fmtQty(r.bnQty, s.bnStep) + '）',
      '欧易拆分 50/30/20：' + splitText(r.okxSplit, s.lotSz, '张') + '（总量 ' + fmtQty(r.okxQty, s.lotSz) + ' 张）',
    ];
    if (r.warn.length) lines.push('提示：' + r.warn.join('；'));
    const text = lines.join('\n');
    const done = () => {
      const btn = document.getElementById('btnCopyPlan');
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = '一键复制执行摘要'; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (_) { window.prompt('复制以下执行摘要', text); }
    document.body.removeChild(ta);
  }

  /* ===== LIGHTBOX ===== */
  function openLightbox(images, title, idx) {
    state.lbImages = images;
    state.lbTitle = title;
    state.lbIndex = idx;
    updateLightbox();
    document.getElementById('lightbox').classList.remove('hidden');
  }
  function closeLightbox() {
    document.getElementById('lightbox').classList.add('hidden');
  }
  function stepLightbox(delta) {
    if (!state.lbImages.length) return;
    state.lbIndex = (state.lbIndex + delta + state.lbImages.length) % state.lbImages.length;
    updateLightbox();
  }
  function updateLightbox() {
    const img = document.getElementById('lbImg');
    img.src = './' + state.lbImages[state.lbIndex];
    document.getElementById('lbCaption').textContent =
      `${state.lbTitle} （${state.lbIndex + 1} / ${state.lbImages.length}）· 按 Esc 或点击背景关闭`;
    const multi = state.lbImages.length > 1;
    document.getElementById('lbPrev').style.display = multi ? 'block' : 'none';
    document.getElementById('lbNext').style.display = multi ? 'block' : 'none';
  }

  init().catch((err) => {
    document.getElementById('headerMeta').textContent = '加载数据失败：' + err.message;
  });

  /* ===== v2.2: 新机会上墙 → 开仓前历史教训自动评估 → 终态回流样本 ===== */
  // 评估规则与 scripts/sync_active_signal.py 完全一致（多空镜像）。仅作开仓前参考，不替代任何硬门。
  const V22_RISK_MAP = {
    weak_pattern: ['weak_pattern_chase', '弱形', true],
    steep_neckline: ['weak_pattern_chase', '颈线明显斜', true],
    downtrend_bounce: ['weak_pattern_chase', '下跌反弹伪头肩', true],
    low_liquidity: ['fake_volume_break', '低成交量小币', false],
    fake_volume: ['fake_volume_break', '无量突破', false],
    chasing_away: ['tail_wave_chase', '偏离颈线追单', true],
  };
  const V22_FLAG_ORDER = ['weak_pattern', 'steep_neckline', 'downtrend_bounce', 'low_liquidity', 'fake_volume', 'chasing_away'];
  const V22_VERDICT = {
    pass: { label: '标准放行', icon: '✅' },
    half_size: { label: '减半慎试', icon: '⚠️' },
    skip: { label: '建议放弃', icon: '⛔' },
  };
  const V22_STAGE = {
    first_break_prep: '15m 首破预备',
    stage_first_entry_hint: '有效突破 · 首次入场',
    retest_ready: '回踩颈线可入',
  };
  const V22_REGIME = { with_btc: '顺 BTC/ETH', counter_btc: '逆大盘', neutral: '震荡/中性' };

  function v22CalcRr(direction, entry, stop, tp1) {
    if (!(entry > 0) || !(stop > 0) || !(tp1 > 0)) return null;
    const risk = direction === 'short' ? stop - entry : entry - stop;
    const reward = direction === 'short' ? entry - tp1 : tp1 - entry;
    if (risk <= 0 || reward <= 0) return null;
    return Math.round((reward / risk) * 100) / 100;
  }

  function v22CaseDir(side) {
    const s = String(side || '');
    if (s.includes('做空')) return 'short';
    if (s.includes('做多')) return 'long';
    return '';
  }

  function v22Similar(sig, matchedTags, limit) {
    const cases = (ledgerData && ledgerData.cases) || [];
    const base = String(sig.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace('SWAP', '');
    const scored = cases.map((c, idx) => {
      let score = 0;
      if (v22CaseDir(c.side) === sig.direction) score += 3;
      const tags = new Set(c.error_tags || []);
      matchedTags.forEach((t) => { if (tags.has(t)) score += 2; });
      if (sig.tf && String(c.tf || '').includes(sig.tf)) score += 1;
      if (base.length >= 4 && String(c.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').includes(base.slice(0, 4))) score += 1;
      if (!matchedTags.length && !tags.size && c.category === 'good_practice') score += 1;
      return { score, idx, id: c.case_id };
    });
    scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
    return scored.filter((x) => x.score > 0).slice(0, limit || 3).map((x) => x.id);
  }

  function v22Evaluate(sig) {
    const rules = ruleMap || {};
    const reasons = [];
    const matched = [];
    const hits = [];
    let coreRed = 0;
    const addRule = (t) => { if (rules[t] && !matched.includes(t)) matched.push(t); };
    let rr = (typeof sig.rr === 'number' && isFinite(sig.rr)) ? sig.rr : null;
    if (rr === null) rr = v22CalcRr(sig.direction, sig.entry_price, sig.stop_loss, sig.tp1);
    const flags = (sig.defect_flags || []).slice();
    const angle = sig.neckline_angle_deg;
    if (typeof angle === 'number' && Math.abs(angle) >= 15 && !flags.includes('steep_neckline')) flags.push('steep_neckline');
    const remaining = sig.remaining_to_fib10_pct;
    if (typeof remaining === 'number' && remaining < 20 && !flags.includes('near_fib10')) flags.push('near_fib10');

    let skip = false;
    let half = false;
    if (rr === null) {
      reasons.push('盈亏比无法计算（缺入场/止损/TP1 或方向不符），按不放行处理');
      half = true;
    } else if (rr < 1.0) {
      reasons.push('盈亏比 ' + rr.toFixed(2) + ' < 1.0，低于硬门');
      skip = true;
    }
    if (flags.includes('near_fib10')) {
      const txt = typeof remaining === 'number' ? '距 fib 1.0 剩余空间 ' + remaining + '%' : '距 fib 1.0 空间近尽';
      reasons.push(txt + ' < 20%，空间近尽，已兑现放弃');
      skip = true;
    }
    const lightName = { red: '红灯', yellow: '黄灯', green: '绿灯' };
    V22_FLAG_ORDER.forEach((f) => {
      if (!flags.includes(f)) return;
      const [tag, label, core] = V22_RISK_MAP[f];
      const r = rules[tag] || {};
      const st = r.status || 'green';
      addRule(tag);
      hits.push({ flag: f, tag, label, status: st, count: r.count || 0, name: r.name || tag });
      reasons.push(label + ' → #' + (r.name || tag) + '（' + (lightName[st] || st) + '，历史 ' + (r.count || 0) + ' 次）');
      if (st === 'red' && core) coreRed += 1;
      else if (st === 'red' || st === 'yellow') half = true;
    });
    const regime = sig.market_regime || 'neutral';
    const cluster = sig.cluster_count || 1;
    if (regime === 'counter_btc') {
      addRule('counter_trend_cluster');
      const r = rules.counter_trend_cluster || {};
      const st = r.status || 'red';
      hits.push({ flag: 'counter_btc', tag: 'counter_trend_cluster', label: '逆大盘', status: st, count: r.count || 0, name: r.name || 'counter_trend_cluster' });
      reasons.push('逆大盘（逆 BTC/ETH）→ #逆大盘同源扎堆（历史 ' + (r.count || 0) + ' 次）');
      if (st === 'red') coreRed += 1; else half = true;
    }
    if (cluster >= 2) {
      addRule('cluster_overexposure');
      const r = rules.cluster_overexposure || {};
      hits.push({ flag: 'cluster', tag: 'cluster_overexposure', label: '同向同批 ' + cluster + ' 笔', status: r.status || 'red', count: r.count || 0, name: r.name || 'cluster_overexposure' });
      reasons.push('同向同批 ' + cluster + ' 笔 → #同源批簇/跨所叠加，全组最多选 1 笔');
      if (cluster >= 3 || regime === 'counter_btc') half = true;
    }
    if (sig.stage === 'first_break_prep') {
      reasons.push('15m 首破预备：尚未满有效突破确认根数，仅预备观察');
      half = true;
    }
    if (coreRed >= 2) {
      reasons.push('命中 ' + coreRed + ' 条红灯核心结构缺陷');
      skip = true;
    } else if (coreRed === 1) {
      half = true;
    }
    const verdict = skip ? 'skip' : (half ? 'half_size' : 'pass');
    if (verdict === 'pass') {
      reasons.push((hits.length ? '未触发减半或放弃条件' : '无红/黄灯踩雷') + '，盈亏比 ' + rr.toFixed(2) + ' ≥ 1.0');
    }
    return { verdict, rr, matched_rules: matched, reasons, hits, similar_case_ids: v22Similar(sig, matched, 3) };
  }

  function v22SimCardHtml(cid) {
    const c = ((ledgerData && ledgerData.cases) || []).find((x) => x.case_id === cid);
    if (!c) return '';
    const thumb = c.images && c.images.length ? './' + c.images[0] : '';
    const lesson = c.absorbed || c.summary || '';
    return '<button type="button" class="sim-card" data-open-case="' + esc(c.case_id) + '" title="点击查看案例详情">' +
      (thumb ? '<img src="' + thumb + '" alt="' + esc(plain(c.title)) + '" loading="lazy" />' : '<div class="sim-noimg">无图</div>') +
      '<div class="sim-body">' +
      '<div class="case-badges">' + catBadgeHtml(c) +
      (c.r_multiple ? '<span class="tag">' + esc(c.r_multiple) + '</span>' : '') + '</div>' +
      '<div class="sim-title">[' + esc(dispId(c.case_id)) + '] ' + esc(c.symbol) + ' · ' + esc(c.tf) + '</div>' +
      '<div class="sim-lesson">' + esc(plain(lesson.length > 70 ? lesson.slice(0, 70) + '…' : lesson)) + '</div>' +
      '</div></button>';
  }

  function v22EvalHtml(sig, ev, key) {
    const v = V22_VERDICT[ev.verdict] || V22_VERDICT.half_size;
    const chips = ev.hits.length
      ? ev.hits.map((h) => '<span class="chip st-' + h.status + ' eval-hit">' +
          (h.status === 'red' ? '🔴' : h.status === 'yellow' ? '🟡' : '🟢') + ' ' + esc(h.label) + ' · #' + esc(h.name) + ' ×' + h.count + '</span>').join('')
      : '<span class="chip st-green eval-hit">🟢 未踩中历史红/黄灯教训</span>';
    const sims = (ev.similar_case_ids || []).map(v22SimCardHtml).join('');
    return '<div class="eval-block">' +
      '<div class="eval-verdict-row"><span class="verdict-badge v-' + ev.verdict + '">' + v.icon + ' ' + v.label + '</span>' +
      '<span class="eval-rr">盈亏比 ' + (ev.rr === null || ev.rr === undefined ? '—' : Number(ev.rr).toFixed(2)) + '</span></div>' +
      '<div class="eval-sub">踩中的历史教训</div><div class="eval-hits">' + chips + '</div>' +
      '<ul class="eval-reasons">' + ev.reasons.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' +
      (sims ? '<div class="eval-sub">最相似历史正/反面案例（点击看详情）</div><div class="sim-grid">' + sims + '</div>' : '') +
      '<div class="eval-actions"><button type="button" class="btn-sm btn-primary" data-fill-calc="' + esc(key) + '">🧮 一键带入跨所抄单器</button></div>' +
      '</div>';
  }

  const v22FillStore = {};

  function v22BaseOf(symbol) {
    let x = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    x = x.replace(/SWAP$/, '').replace(/USDT$/, '');
    return x.replace(/^1000/, '');
  }

  function v22MatchPreset(symbol, exchange) {
    const base = v22BaseOf(symbol);
    if (!base) return 'custom';
    for (const p of SPEC_PRESETS) {
      if (base === v22BaseOf(p.bn) || base === v22BaseOf(p.okx)) return p.id;
    }
    return 'custom';
  }

  function v22FillCalc(key) {
    let f = v22FillStore[key];
    if (!f) return;
    if (!(f.entry_price > 0) || !(f.stop_loss > 0)) {
      window.alert('请先填好入场价和止损价，再带入抄单器。');
      return;
    }
    if (key === 'trial') f = Object.assign({}, f, { symbol: document.getElementById('tSymbol').value.trim() });
    const preset = v22MatchPreset(f.symbol, f.exchange);
    document.getElementById('cPreset').value = preset;
    applyPreset(preset);
    document.getElementById('cPriceEx').value = f.exchange === 'okx' ? 'okx' : 'binance';
    document.getElementById('cSide').value = f.direction === 'long' ? 'long' : 'short';
    document.getElementById('cEntry').value = f.entry_price > 0 ? f.entry_price : '';
    document.getElementById('cStop').value = f.stop_loss > 0 ? f.stop_loss : '';
    document.getElementById('cTp1').value = f.tp1 > 0 ? f.tp1 : '';
    document.getElementById('cTp2').value = '';
    renderCalc();
    switchTab('calc');
    const outEl = document.getElementById('calcOutput');
    if (outEl) {
      outEl.classList.remove('calc-flash');
      void outEl.offsetWidth;
      outEl.classList.add('calc-flash');
    }
    const card = document.querySelector('#tab-calc .calc-card');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function v22BindEvalEvents(root) {
    root.querySelectorAll('[data-fill-calc]').forEach((b) => {
      b.addEventListener('click', () => v22FillCalc(b.dataset.fillCalc));
    });
    root.querySelectorAll('[data-open-case]').forEach((b) => {
      b.addEventListener('click', () => openCaseModal(b.dataset.openCase));
    });
  }

  function v22SignalCardHtml(s, i) {
    const key = 'sig:' + i;
    v22FillStore[key] = s;
    // 页面当场按最新雷达重算评估（与同步脚本同规则），保证雷达状态变化后评估同步更新
    const ev = v22Evaluate(s);
    const dirTxt = s.direction === 'long' ? '倒头肩做多' : '头肩顶做空';
    const px = (x) => (typeof x === 'number' && x > 0 ? fmtPrice(x) : '—');
    return '<article class="active-signal">' +
      '<div class="as-head"><div class="as-title">' + esc(s.symbol) + ' <span class="tag">' + esc(s.tf) + '</span>' +
      '<span class="tag ' + (s.direction === 'long' ? 'dir-long' : 'dir-short') + '">' + dirTxt + '</span></div>' +
      '<span class="verdict-badge v-' + ev.verdict + '">' + V22_VERDICT[ev.verdict].icon + ' ' + V22_VERDICT[ev.verdict].label + '</span></div>' +
      '<div class="as-grid">' +
      '<div><span>阶段</span><b>' + esc(V22_STAGE[s.stage] || s.stage) + '</b></div>' +
      '<div><span>交易所</span><b>' + (s.exchange === 'okx' ? '欧易' : '币安') + '</b></div>' +
      '<div><span>入场</span><b>' + px(s.entry_price) + '</b></div>' +
      '<div><span>止损</span><b>' + px(s.stop_loss) + '</b></div>' +
      '<div><span>TP1</span><b>' + px(s.tp1) + '</b></div>' +
      '<div><span>盈亏比</span><b>' + (ev.rr === null ? '—' : ev.rr.toFixed(2)) + '</b></div>' +
      '<div><span>大盘</span><b>' + esc(V22_REGIME[s.market_regime] || '—') + '</b></div>' +
      '<div><span>同批数</span><b>' + esc(s.cluster_count || 1) + '</b></div>' +
      '</div>' +
      (s.chart_path ? '<img class="as-chart" src="./' + esc(s.chart_path) + '" alt="' + esc(s.symbol) + ' 信号图" loading="lazy" data-chart="' + esc(s.chart_path) + '" />' : '') +
      '<div class="as-time muted-note">发现于 ' + esc(String(s.detected_at_bj || '').replace('T', ' ').replace('+08:00', '')) + '（北京时间）</div>' +
      v22EvalHtml(s, ev, key) +
      '</article>';
  }

  let trialUserToggled = false;

  function renderActiveSignals() {
    const list = document.getElementById('activeSignalsList');
    const meta = document.getElementById('activeSignalsMeta');
    const sigs = (activeSignalsData && Array.isArray(activeSignalsData.signals)) ? activeSignalsData.signals : [];
    const trial = document.getElementById('trialBox');
    const intro = document.getElementById('liveEvalIntro');
    if (!sigs.length) {
      // 无活跃机会：收成一条极简横幅，试算器默认折叠，首屏直接看到红灯必检与雷达
      list.innerHTML = '<div class="active-empty active-empty-compact"><span>当前暂无待评估新机会</span>' +
        '<button type="button" class="btn-sm btn-primary" id="btnOpenTrial">+ 手动评估一笔新机会</button></div>';
      meta.textContent = '';
      if (intro) intro.classList.add('hidden');
      if (!trialUserToggled) trial.open = false;
      const btn = document.getElementById('btnOpenTrial');
      if (btn) btn.addEventListener('click', () => {
        trialUserToggled = true;
        trial.open = !trial.open;
        btn.textContent = trial.open ? '收起手动评估' : '+ 手动评估一笔新机会';
        if (trial.open) {
          trial.scrollIntoView({ behavior: 'smooth', block: 'start' });
          const first = document.getElementById('tSymbol');
          if (first && window.innerWidth > 768) first.focus({ preventScroll: true });
        }
      });
      return;
    }
    if (intro) intro.classList.remove('hidden');
    meta.textContent = '活跃 ' + sigs.length + ' 条';
    trial.open = false;
    list.innerHTML = sigs.map(v22SignalCardHtml).join('');
    v22BindEvalEvents(list);
    list.querySelectorAll('[data-chart]').forEach((img) => {
      img.addEventListener('click', () => openLightbox([img.dataset.chart], img.alt, 0));
    });
  }

  function renderTrial() {
    const num = (id) => { const v = parseFloat(document.getElementById(id).value); return isFinite(v) ? v : null; };
    const flags = Array.from(document.querySelectorAll('#tFlags input:checked')).map((x) => x.value);
    const sig = {
      symbol: document.getElementById('tSymbol').value.trim(),
      exchange: 'binance',
      tf: document.getElementById('tTf').value,
      direction: document.getElementById('tDir').value,
      stage: document.getElementById('tStage').value,
      entry_price: num('tEntry'),
      stop_loss: num('tStop'),
      tp1: num('tTp1'),
      market_regime: document.getElementById('tRegime').value,
      cluster_count: Math.max(1, parseInt(document.getElementById('tCluster').value, 10) || 1),
      remaining_to_fib10_pct: num('tRemain'),
      defect_flags: flags,
    };
    const rrEl = document.getElementById('tRr');
    const box = document.getElementById('trialResult');
    const isShort = sig.direction === 'short';
    const dirTxt = isShort ? '做空' : '做多';
    const probs = [];
    const rawOf = (id) => document.getElementById(id).value.trim();
    [['tEntry', '入场价', sig.entry_price], ['tStop', '止损价', sig.stop_loss], ['tTp1', 'TP1', sig.tp1]].forEach(([id, name, v]) => {
      if (rawOf(id) !== '' && !(v > 0)) probs.push(name + '必须大于 0');
    });
    if (rawOf('tRemain') !== '' && sig.remaining_to_fib10_pct < 0) probs.push('距 fib 1.0 剩余空间不能是负数');
    if (sig.entry_price > 0 && sig.stop_loss > 0) {
      if (isShort && sig.stop_loss <= sig.entry_price) probs.push('做空时止损价必须高于入场价（现在止损 ' + fmtPrice(sig.stop_loss) + ' ≤ 入场 ' + fmtPrice(sig.entry_price) + '），请检查是否填反');
      if (!isShort && sig.stop_loss >= sig.entry_price) probs.push('做多时止损价必须低于入场价（现在止损 ' + fmtPrice(sig.stop_loss) + ' ≥ 入场 ' + fmtPrice(sig.entry_price) + '），请检查是否填反');
    }
    if (sig.entry_price > 0 && sig.tp1 > 0) {
      if (isShort && sig.tp1 >= sig.entry_price) probs.push('做空时 TP1 必须低于入场价（现在 TP1 ' + fmtPrice(sig.tp1) + ' ≥ 入场 ' + fmtPrice(sig.entry_price) + '）');
      if (!isShort && sig.tp1 <= sig.entry_price) probs.push('做多时 TP1 必须高于入场价（现在 TP1 ' + fmtPrice(sig.tp1) + ' ≤ 入场 ' + fmtPrice(sig.entry_price) + '）');
    }
    if (probs.length) {
      rrEl.value = '价格有误';
      delete box.dataset.verdict;
      delete v22FillStore.trial;
      box.innerHTML = '<div class="eval-error">⚠️ ' + dirTxt + '价格填写有误，请先改正：<ul>' +
        probs.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' +
        '<div class="muted-note" style="margin:4px 0 0">' + (isShort ? '做空应满足：止损价 ＞ 入场价 ＞ TP1' : '做多应满足：TP1 ＞ 入场价 ＞ 止损价') + '</div></div>';
      return;
    }
    const rr = v22CalcRr(sig.direction, sig.entry_price, sig.stop_loss, sig.tp1);
    const anyPx = sig.entry_price || sig.stop_loss || sig.tp1;
    rrEl.value = rr !== null ? rr.toFixed(2) : '';
    if (!anyPx && !flags.length && sig.market_regime === 'neutral' && sig.cluster_count < 2 && sig.remaining_to_fib10_pct === null) {
      box.innerHTML = '<div class="active-empty">填入入场价、止损价、TP1，或勾选结构风险，即实时给出历史教训碰撞结果。</div>';
      return;
    }
    const ev = v22Evaluate(sig);
    v22FillStore.trial = sig;
    box.innerHTML = v22EvalHtml(sig, ev, 'trial');
    box.dataset.verdict = ev.verdict;
    v22BindEvalEvents(box);
  }

  function bindV22Events() {
    ['tSymbol', 'tTf', 'tDir', 'tStage', 'tEntry', 'tStop', 'tTp1', 'tRegime', 'tCluster', 'tRemain'].forEach((id) => {
      const el = document.getElementById(id);
      el.addEventListener('input', renderTrial);
      el.addEventListener('change', renderTrial);
    });
    document.querySelectorAll('#tFlags input').forEach((el) => el.addEventListener('change', renderTrial));
    document.getElementById('trialBox').addEventListener('toggle', (e) => {
      if (e.isTrusted) trialUserToggled = true;
    });
    document.getElementById('trialBox').querySelector('summary').addEventListener('click', () => { trialUserToggled = true; });
    document.getElementById('tSymbolList').innerHTML = SPEC_PRESETS.map((p) => '<option value="' + esc(p.bn) + '"></option>').join('');
    document.getElementById('caseModalClose').addEventListener('click', closeCaseModal);
    document.getElementById('caseModal').addEventListener('click', (e) => {
      if (e.target.id === 'caseModal') closeCaseModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !document.getElementById('caseModal').classList.contains('hidden') &&
          document.getElementById('lightbox').classList.contains('hidden')) closeCaseModal();
    });
  }

  function openCaseModal(cid) {
    const c = ((ledgerData && ledgerData.cases) || []).find((x) => x.case_id === cid);
    if (!c) return;
    const body = document.getElementById('caseModalBody');
    body.innerHTML = caseCardHtml(c);
    bindCaseGridEvents(body);
    document.getElementById('caseModal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }
  function closeCaseModal() {
    document.getElementById('caseModal').classList.add('hidden');
    document.body.style.overflow = '';
  }

  function v22ParseR(v) {
    const m = String(v || '').match(/([+-]?\d+(?:\.\d+)?)\s*R/);
    return m ? parseFloat(m[1]) : null;
  }

  function renderEvalAccuracy() {
    const box = document.getElementById('evalAccBody');
    if (!box) return;
    const cases = ((ledgerData && ledgerData.cases) || []).filter((c) => c.pre_trade_eval && c.pre_trade_eval.verdict);
    if (!cases.length) {
      box.innerHTML = '<div class="active-empty">0 笔带事前评估的新结案样本（随后续新信号闭环自动累计）。</div>';
      return;
    }
    const rows = ['pass', 'half_size', 'skip'].map((k) => {
      const arr = cases.filter((c) => c.pre_trade_eval.verdict === k);
      const good = arr.filter((c) => c.category === 'good_practice').length;
      const imp = arr.filter((c) => c.category === 'good_imperfect').length;
      const fail = arr.filter((c) => c.category === 'failure_lesson').length;
      const rs = arr.map((c) => v22ParseR(c.r_multiple)).filter((x) => x !== null);
      const avg = rs.length ? (rs.reduce((a, b) => a + b, 0) / rs.length) : null;
      const v = V22_VERDICT[k];
      return '<tr><td><span class="verdict-badge v-' + k + '">' + v.icon + ' ' + v.label + '</span></td>' +
        '<td>' + arr.length + '</td><td class="c-green">' + good + '</td><td class="c-yellow">' + imp + '</td><td class="c-red">' + fail + '</td>' +
        '<td>' + (avg === null ? '—' : (avg >= 0 ? '+' : '') + avg.toFixed(2) + 'R') + '</td></tr>';
    }).join('');
    box.innerHTML = '<div class="ex-table-wrap"><table class="ex-table eval-acc-table"><thead><tr><th>事前建议</th><th>样本</th><th>成功</th><th>未最大化</th><th>失败</th><th>平均净 R</th></tr></thead><tbody>' +
      rows + '</tbody></table></div><p class="muted-note" style="margin-top:6px">共 ' + cases.length + ' 笔带事前评估的结案样本；平均净 R 仅统计记录了 R 倍数的样本。</p>';
  }
})();
