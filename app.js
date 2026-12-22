(() => {
  const CAT_LABELS = {
    good_practice: '01 成功经验',
    good_imperfect: '02 成功未最大化',
    failure_lesson: '03 失败教训',
  };
  const LEDGER_LABELS = {
    official_oos: '官方主账 OOS',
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
    const [lRes, rRes, pRes] = await Promise.all([
      fetch('./data/review_ledger.json'),
      fetch('./data/lesson_rules.json'),
      fetch('./data/periodic_summaries.json'),
    ]);
    ledgerData = await lRes.json();
    rulesData = await rRes.json();
    periodicData = await pRes.json();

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
    ['cSide', 'cRisk', 'cEntry', 'cStop', 'cFee', 'cMult'].forEach((id) => {
      document.getElementById(id).addEventListener('input', renderCalc);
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
    renderRadar();
    renderCases();
    renderPeriodic();
    renderChecklist();
    renderCalc();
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
              <span class="rc-group">${r.group === 'pattern' ? '形态结构红线' : '风控执行红线'} · <code>${r.tag}</code></span>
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
          <div class="rc-guard">封堵状态：<strong>${esc(r.guard_status)}</strong>（${esc(r.pr_ref)}）</div>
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
    const cImp = all.filter((c) => c.category === 'good_imperfect').length;
    const cFail = all.filter((c) => c.category === 'failure_lesson').length;

    document.getElementById('catPills').innerHTML = `
      <button class="pill ${state.cat === 'all' ? 'active' : ''}" data-cat="all">全部 (${cAll})</button>
      <button class="pill cat-good ${state.cat === 'good_practice' ? 'active' : ''}" data-cat="good_practice">01 成功经验 (${cGood})</button>
      <button class="pill cat-imp ${state.cat === 'good_imperfect' ? 'active' : ''}" data-cat="good_imperfect">02 成功未最大化 (${cImp})</button>
      <button class="pill cat-fail ${state.cat === 'failure_lesson' ? 'active' : ''}" data-cat="failure_lesson">03 失败教训 (${cFail})</button>
    `;

    const filtered = all.filter((c) => {
      if (state.cat !== 'all' && c.category !== state.cat) return false;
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

    const periodNote = state.periodFilter ? ` · 时段限定：${state.periodFilter.id}` : '';
    document.getElementById('casesMeta').textContent = `当前匹配 ${filtered.length} / ${all.length} 组案例${periodNote}`;

    const grid = document.getElementById('casesGrid');
    if (!filtered.length) {
      grid.innerHTML = '<div class="card">暂无匹配案例，请调整筛选条件。</div>';
      return;
    }

    grid.innerHTML = filtered.map((c) => {
      const thumb = c.images && c.images.length ? './' + c.images[0] : '';
      const sva = c.script_vs_actual || {};
      const errBadges = (c.error_tags || []).map((t) =>
        `<span class="tag err-tag" data-filter-tag="${t}">#${esc(ruleMap[t]?.name || t)}</span>`
      ).join('');
      return `
        <article class="case-card">
          ${thumb ? `
            <div class="case-thumb-wrap" data-open-lb="${c.case_id}">
              <img class="case-thumb" src="${thumb}" alt="${esc(c.title)}" loading="lazy" />
              ${c.images.length > 1 ? `<span class="img-count-badge">共 ${c.images.length} 张 · 点击全屏</span>` : '<span class="img-count-badge">点击全屏看图</span>'}
            </div>
          ` : ''}
          <div class="case-body">
            <div class="case-badges">
              <span class="tag cat-${c.category}">${CAT_LABELS[c.category]}</span>
              <span class="tag ledger-${c.ledger_type}">${LEDGER_LABELS[c.ledger_type]}</span>
              <span class="tag">${esc(c.tf)} · ${esc(c.side)}</span>
              ${c.r_multiple ? `<span class="tag">${esc(c.r_multiple)}</span>` : ''}
              ${c.cluster_id ? `<span class="tag">同批簇</span>` : ''}
            </div>
            <h3 class="case-title">[${esc(c.case_id)}] ${esc(c.symbol)} · ${esc(c.title)}</h3>
            <div class="case-meta-line">
              <span>📅 ${esc(c.date)} (${esc(c.iso_week)})</span>
            </div>
            ${errBadges ? `<div class="case-badges">${errBadges}</div>` : ''}
            <p class="case-summary">${esc(c.summary)}</p>
            <details class="sva-box">
              <summary>📋 官方剧本 vs 实际路径（5 行对照）</summary>
              <table class="sva-table">
                <tr><td>入场价</td><td>${esc(sva.entry || '-')}</td></tr>
                <tr><td>仓位/容亏</td><td>${esc(sva.sizing || '-')}</td></tr>
                <tr><td>止损/移损</td><td>${esc(sva.sl_move || '-')}</td></tr>
                <tr><td>50/30/20</td><td>${esc(sva.tp_split || '-')}</td></tr>
                <tr><td>撤单双清</td><td>${esc(sva.cleanup || '-')}</td></tr>
              </table>
            </details>
            <div class="case-absorbed">✅ ${esc(c.absorbed)}</div>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-open-lb]').forEach((el) => {
      el.addEventListener('click', () => {
        const c = ledgerData.cases.find((x) => x.case_id === el.dataset.openLb);
        if (c && c.images.length) openLightbox(c.images, `[${c.case_id}] ${c.symbol} · ${c.title}`, 0);
      });
    });
    grid.querySelectorAll('[data-filter-tag]').forEach((el) => {
      el.addEventListener('click', () => {
        state.tag = el.dataset.filterTag;
        document.getElementById('filterTag').value = state.tag;
        renderCases();
      });
    });
  }

  /* ===== TAB 3: WEEKLY / MONTHLY PERIODIC ===== */
  function renderPeriodic() {
    const all = ledgerData.cases;
    const oosCases = all.filter((c) => c.ledger_type === 'official_oos');
    const oosTarget = ledgerData.oos_target || 50;
    const oosPct = Math.min(100, Math.round((oosCases.length / oosTarget) * 100));
    const cGood = all.filter((c) => c.category === 'good_practice').length;
    const cImp = all.filter((c) => c.category === 'good_imperfect').length;
    const cFail = all.filter((c) => c.category === 'failure_lesson').length;

    document.getElementById('oosOverview').innerHTML = `
      <div class="oos-head">
        <div>
          <h2 style="margin:0;font-size:16px">📈 可持续样本积累总览 & OOS 独立样本进度</h2>
          <p class="muted-note" style="margin:4px 0 0">总计 ${all.length} 组案例（成功 ${cGood} · 未最大化 ${cImp} · 失败教训 ${cFail}）｜实盘副账与历史截图硬隔离，绝不污染官方 OOS 分母</p>
        </div>
        <div style="font-size:14px;font-weight:700;color:var(--accent)">官方主账 OOS：${oosCases.length} / ${oosTarget} 单（${oosPct}%）</div>
      </div>
      <div class="oos-bar-wrap">
        <div class="progress-track" style="height:10px"><div class="progress-fill" style="width:${oosPct}%;background:var(--accent)"></div></div>
      </div>
      <div class="cat-ratio-bar" title="成功 / 未最大化 / 失败教训 占比">
        <div style="width:${(cGood/all.length)*100}%;background:var(--green)"></div>
        <div style="width:${(cImp/all.length)*100}%;background:var(--yellow)"></div>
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
      const imp = items.filter((x) => x.category === 'good_imperfect').length;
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
              <div class="period-block"><h4>🔴 最大教训</h4><p style="margin:0">${esc(sum.biggest_lesson)}</p></div>
              <div class="period-block"><h4>🟢 最值钱经验</h4><p style="margin:0">${esc(sum.most_valuable_practice)}</p></div>
              <div class="period-block"><h4>🛡️ 已落地硬门与规则</h4><ul>${(sum.guards_shipped || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
              <div class="period-block"><h4>🎯 下阶段盯防重点</h4><p style="margin:0">${esc(sum.next_focus)}</p></div>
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
            <strong>[${esc(r.name)}]</strong> ${esc(r.checklist_prompt)}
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

  function computeCalc() {
    const side = document.getElementById('cSide').value;
    const risk = parseFloat(document.getElementById('cRisk').value) || 0;
    const entry = parseFloat(document.getElementById('cEntry').value) || 0;
    const stop = parseFloat(document.getElementById('cStop').value) || 0;
    const feePct = (parseFloat(document.getElementById('cFee').value) || 0) / 100;
    const mult = parseFloat(document.getElementById('cMult').value) || 1;

    const valid = risk > 0 && entry > 0 && stop > 0 && (
      (side === 'short' && stop > entry) || (side === 'long' && stop < entry)
    );
    if (!valid) return null;

    const slDist = Math.abs(stop - entry);
    const slPct = slDist / entry;
    const effSlPct = slPct + feePct;
    const notional = risk / effSlPct;
    const maxSafeLev = Math.max(1, Math.floor(1 / (slPct * 1.25)));
    const dir = side === 'short' ? -1 : 1;

    const tp1 = entry + dir * slDist * 1.272;
    const tp2 = entry + dir * slDist * 1.618;
    const tp3 = entry + dir * slDist * 2.0;
    const bePrice = entry * (1 + dir * feePct);

    return { side, risk, entry, stop, feePct, mult, slPct, effSlPct, notional, maxSafeLev, tp1, tp2, tp3, bePrice };
  }

  function renderCalc() {
    const out = document.getElementById('calcOutput');
    const r = computeCalc();
    if (!r) {
      out.innerHTML = '<div class="muted-note" style="color:var(--red)">请输入有效价格（做空时止损须高于入场，做多时止损须低于入场）。</div>';
      return;
    }
    const okxDiv = r.mult;
    out.innerHTML = `
      <div class="calc-kpis">
        <div class="calc-kpi"><span>建议名义仓位</span><strong>${r.notional.toFixed(2)} USDT</strong></div>
        <div class="calc-kpi"><span>1.25× 最高安全整数杠杆</span><strong class="c-accent">${r.maxSafeLev}x</strong></div>
        <div class="calc-kpi"><span>官方止损距（含费）</span><strong>${(r.slPct*100).toFixed(2)}% (${(r.effSlPct*100).toFixed(2)}%)</strong></div>
        <div class="calc-kpi"><span>TP1后含费保本移损</span><strong class="c-green">${fmtPrice(r.bePrice)}</strong></div>
      </div>
      <table class="ex-table">
        <thead>
          <tr><th>执行节点</th><th>币安参考价 (${r.mult}×)</th><th>欧易单币对照价 (1×)</th><th>操作说明</th></tr>
        </thead>
        <tbody>
          <tr><td>入场参考</td><td>${fmtPrice(r.entry)}</td><td>${fmtPrice(r.entry / okxDiv)}</td><td>贴颈挂单 / 0.50–0.618 分批</td></tr>
          <tr><td class="c-red">官方止损</td><td class="c-red">${fmtPrice(r.stop)}</td><td class="c-red">${fmtPrice(r.stop / okxDiv)}</td><td>强平内侧原生 STOP_MARKET</td></tr>
          <tr><td class="c-green">TP1 (50%) · 1.272</td><td>${fmtPrice(r.tp1)}</td><td>${fmtPrice(r.tp1 / okxDiv)}</td><td>成交后无空窗推含费保本</td></tr>
          <tr><td class="c-green">TP2 (30%) · 1.618</td><td>${fmtPrice(r.tp2)}</td><td>${fmtPrice(r.tp2 / okxDiv)}</td><td>成交后无空窗推至 TP1 锁正盈</td></tr>
          <tr><td class="c-accent">TP3 (20%) · 2.0H</td><td>${fmtPrice(r.tp3)}</td><td>${fmtPrice(r.tp3 / okxDiv)}</td><td>固定上限 + 小周期结构移动止损双轨</td></tr>
        </tbody>
      </table>
    `;
  }

  function copyCalcPlan() {
    const r = computeCalc();
    if (!r) return;
    const text = [
      `[${r.side === 'short' ? '头肩顶做空' : '倒头肩做多'}] 单笔最大可亏 ${r.risk}U | 名义仓位 ${r.notional.toFixed(2)}U | 1.25×安全杠杆 ${r.maxSafeLev}x`,
      `币安(${r.mult}×)：入场 ${fmtPrice(r.entry)} | 止损 ${fmtPrice(r.stop)} | TP1(50%) ${fmtPrice(r.tp1)} | TP2(30%) ${fmtPrice(r.tp2)} | TP3(20%) ${fmtPrice(r.tp3)} | 保本 ${fmtPrice(r.bePrice)}`,
      r.mult > 1 ? `欧易(1×)：入场 ${fmtPrice(r.entry/r.mult)} | 止损 ${fmtPrice(r.stop/r.mult)} | TP1 ${fmtPrice(r.tp1/r.mult)} | TP2 ${fmtPrice(r.tp2/r.mult)} | TP3 ${fmtPrice(r.tp3/r.mult)}` : '',
    ].filter(Boolean).join('\n');
    navigator.clipboard?.writeText(text).then(() => {
      const btn = document.getElementById('btnCopyPlan');
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = '复制抄单摘要'; }, 1500);
    });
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
})();
