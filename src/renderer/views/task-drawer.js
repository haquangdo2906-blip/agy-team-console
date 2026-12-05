(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});
  const store = AGY.store || (typeof require === 'function' ? require('../state/store') : {});

  const { $, h, setChildren, iconSvg, setBtnContent, planBadgeEl, toast, getBridgeFn, callBridge, writeClipboardReliable } = store;

  let lastDrawerTrigger = null;
  let lastDrawerTriggerTaskId = null;
  let lastDrawerTriggerId = null;

  function setDirty(flag) {
    const S = store.state;
    const next = Boolean(flag);
    if (next) S.editRev += 1;
    S.dirty = next;
    const pill = $('#d-dirty');
    if (pill) pill.hidden = !S.dirty;
  }

  function confirmDiscardIfDirty() {
    const S = store.state;
    if (!S.current || !S.dirty) return true;
    return window.confirm(
      i18n.tx(
        S.lang,
        'Việc này đang sửa dở chưa lưu. Đóng luôn và bỏ phần vừa sửa?',
        'Việc này có thay đổi chưa lưu. Đóng và bỏ thay đổi?'
      )
    );
  }

  function resetDeleteConfirm() {
    const S = store.state;
    S.confirmDeleteId = null;
    clearTimeout(S.timers.deleteConfirm);
    const btn = $('#d-delete');
    if (btn) {
      setBtnContent(btn, 'trash', i18n.tx(S.lang, 'Xoá kèo', 'Xoá'));
      btn.classList.remove('confirming');
    }
  }

  function clampDrawerDimensions(w, hPx) {
    const vw = Math.max(420, window.innerWidth || 1280);
    const vh = Math.max(420, window.innerHeight || 800);
    const maxW = Math.floor(vw * 0.96);
    const minW = Math.min(540, maxW);
    const maxH = Math.floor(vh * 0.95);
    const minH = Math.min(480, maxH);
    const width = Math.round(Math.min(maxW, Math.max(minW, Number(w) || i18n.DRAWER_PRESETS.medium.width)));
    const height = Math.round(Math.min(maxH, Math.max(minH, Number(hPx) || i18n.DRAWER_PRESETS.medium.height)));
    return { width, height };
  }

  function applyDrawerSize(w, hPx, { preset = null, save = true } = {}) {
    const S = store.state;
    const { width, height } = clampDrawerDimensions(w, hPx);
    S.drawerSize = { width, height, preset };
    const appliedViaSheet = store.setDynamicCssRule('drawer-size', `#drawer { width: ${width}px; height: ${height}px; }`);
    if (!appliedViaSheet) {
      const drawer = $('#drawer');
      if (drawer && drawer.style) {
        drawer.style.width = `${width}px`;
        drawer.style.height = `${height}px`;
      }
    }
    document.querySelectorAll('.size-preset-btn').forEach((btn) => {
      btn.classList.toggle('active', Boolean(preset) && btn.dataset.drawerPreset === preset);
    });
    if (save) {
      try {
        localStorage.setItem('agy_drawer_size', JSON.stringify(S.drawerSize));
      } catch {
        // ignore
      }
    }
    return { width, height };
  }

  function applyTileScale(px, { save = true } = {}) {
    const S = store.state;
    const clamped = Math.round(Math.min(360, Math.max(200, Number(px) || 240)));
    S.tileScale = clamped;
    const appliedViaSheet = store.setDynamicCssRule('tile-scale', `#d-agents { --agent-tile-min: ${clamped}px; }`);
    if (!appliedViaSheet) {
      const grid = $('#d-agents');
      if (grid && grid.style && typeof grid.style.setProperty === 'function') {
        grid.style.setProperty('--agent-tile-min', `${clamped}px`);
      }
    }
    const slider = $('#d-tile-scale');
    if (slider && Number(slider.value) !== clamped) slider.value = String(clamped);
    const valEl = $('#d-tile-scale-val');
    if (valEl) valEl.textContent = `${clamped}px`;
    if (save) {
      try {
        localStorage.setItem('agy_agent_tile_min', String(clamped));
      } catch {
        // ignore
      }
    }
    return clamped;
  }

  function setDrawerSizeAndMeasure(w, hPx) {
    const applied = applyDrawerSize(w, hPx, { preset: null, save: true });
    const drawer = $('#drawer');
    const firstTile = document.querySelector('#d-agents .agent') || document.querySelector('#d-agents .agent-add-tile');
    const dRect = drawer && !drawer.hidden ? drawer.getBoundingClientRect() : { width: applied.width, height: applied.height };
    const tRect = firstTile && drawer && !drawer.hidden ? firstTile.getBoundingClientRect() : { width: 0, height: 0 };
    return {
      width: Math.round(dRect.width),
      height: Math.round(dRect.height),
      tileWidth: Math.round(tRect.width),
      tileHeight: Math.round(tRect.height),
    };
  }

  function initDrawerResize() {
    const S = store.state;
    try {
      const raw = localStorage.getItem('agy_drawer_size');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Number.isFinite(Number(parsed.width)) && Number.isFinite(Number(parsed.height))) {
          S.drawerSize = {
            width: Number(parsed.width),
            height: Number(parsed.height),
            preset: parsed.preset || null,
          };
        }
      }
      const savedScale = Number(localStorage.getItem('agy_agent_tile_min'));
      if (Number.isFinite(savedScale) && savedScale >= 200 && savedScale <= 360) {
        S.tileScale = savedScale;
      }
      const savedReadyPct = Number(localStorage.getItem('agy_ready_min_pct'));
      if (Number.isFinite(savedReadyPct) && savedReadyPct >= 0 && savedReadyPct <= 90) {
        S.readyMinPct = Math.round(savedReadyPct / 5) * 5;
      }
      const savedAutoDual = localStorage.getItem('agy_auto_launch_secondary');
      if (savedAutoDual === '0') S.autoLaunchSecondary = false;
    } catch {
      // ignore
    }

    applyDrawerSize(S.drawerSize.width, S.drawerSize.height, { preset: S.drawerSize.preset, save: false });
    applyTileScale(S.tileScale, { save: false });

    document.querySelectorAll('.size-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.drawerPreset;
        const p = i18n.DRAWER_PRESETS[key];
        if (!p) return;
        applyDrawerSize(p.width, p.height, { preset: key, save: true });
      });
    });

    const scaleInput = $('#d-tile-scale');
    if (scaleInput) {
      scaleInput.addEventListener('input', (e) => {
        applyTileScale(e.target.value, { save: true });
      });
    }

    const drawer = $('#drawer');
    if (!drawer) return;

    document.querySelectorAll('.drawer-resize').forEach((handle) => {
      let drag = null;

      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = drawer.getBoundingClientRect();
        drag = {
          pointerId: e.pointerId,
          dir: handle.dataset.resize || 'se',
          startX: e.clientX,
          startY: e.clientY,
          startW: rect.width,
          startH: rect.height,
        };
        drawer.classList.add('is-resizing');
        try {
          handle.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      });

      handle.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.pointerId) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        let nextW = drag.startW;
        let nextH = drag.startH;
        if (drag.dir.includes('e')) nextW = drag.startW + dx * 2;
        if (drag.dir.includes('w')) nextW = drag.startW - dx * 2;
        if (drag.dir.includes('s')) nextH = drag.startH + dy * 2;
        applyDrawerSize(nextW, nextH, { preset: null, save: false });
      });

      const endDrag = (e) => {
        if (!drag || e.pointerId !== drag.pointerId) return;
        drag = null;
        drawer.classList.remove('is-resizing');
        try {
          handle.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        applyDrawerSize(S.drawerSize.width, S.drawerSize.height, { preset: null, save: true });
      };

      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
    });
  }

  function setReadyMinPct(rawVal, { save = true, sourceId = '' } = {}) {
    const S = store.state;
    const numeric = Number(rawVal);
    const clamped = Number.isFinite(numeric) ? Math.min(90, Math.max(0, Math.round(numeric / 5) * 5)) : 5;
    S.readyMinPct = clamped;
    if (save) {
      try {
        localStorage.setItem('agy_ready_min_pct', String(clamped));
      } catch {
        // ignore
      }
    }

    ['#ck-ready-range', '#d-ready-range'].forEach((sel) => {
      const input = $(sel);
      if (input && input.id !== sourceId && Number(input.value) !== clamped) {
        input.value = String(clamped);
      }
    });
    ['#ck-ready-range-val', '#d-ready-range-val'].forEach((sel) => {
      const el = $(sel);
      if (el) el.textContent = i18n.formatReadyMinLabel(clamped);
    });
    document.querySelectorAll('.ready-preset-btn[data-ready-pct]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.readyPct) === clamped);
    });

    if (AGY.topbar) AGY.topbar.renderTopbarState();
    if (AGY.boardView) AGY.boardView.renderBoardStatsOnly();
    if (S.view === 'accounts' && AGY.accountsView) {
      const allViews = S.nicks.map(store.cockpitNickView);
      AGY.accountsView.updateCockpitReadyBannerChips(allViews);
    }
    if (S.current && !$('#drawer').hidden) {
      updateDrawerReadyNickChips();
    }
  }

  function buildReadyRangeControl(sliderId, valId) {
    const S = store.state;
    const presetPills = h(
      'div',
      { class: 'ready-preset-pills', role: 'group', 'aria-label': i18n.tx(S.lang, 'Mốc hạn mức chọn nhanh', 'Mốc hạn mức nhanh') },
      ...i18n.READY_THRESHOLD_PRESETS.map(([pctVal, pctLabel]) =>
        h(
          'button',
          {
            type: 'button',
            class: `ready-preset-btn ${S.readyMinPct === pctVal ? 'active' : ''}`.trim(),
            'data-ready-pct': String(pctVal),
            onclick: () => setReadyMinPct(pctVal, { save: true, sourceId: '' }),
          },
          pctLabel
        )
      )
    );

    const rangeInput = h('input', {
      id: sliderId,
      class: 'ready-range-input',
      type: 'range',
      min: '0',
      max: '90',
      step: '5',
      value: String(S.readyMinPct),
      'aria-label': i18n.tx(S.lang, 'Ngưỡng hạn mức sẵn sàng tối thiểu', 'Ngưỡng hạn mức sẵn sàng'),
    });
    rangeInput.addEventListener('input', (e) => {
      setReadyMinPct(e.target.value, { save: true, sourceId: sliderId });
    });

    return h(
      'div',
      { class: 'ready-range-wrap' },
      presetPills,
      h(
        'div',
        { class: 'ready-range-box' },
        h('label', { for: sliderId, class: 'ready-range-label' }, 'Ngưỡng sẵn sàng'),
        rangeInput,
        h('span', { id: valId, class: 'ready-range-val mono' }, i18n.formatReadyMinLabel(S.readyMinPct))
      )
    );
  }

  function ensureAgentNickDefaults(task) {
    if (!task || !Array.isArray(task.agents)) return;
    task.agents.forEach((a) => {
      if (a.nickId && !store.findNick(a.nickId) && store.isLegacyRemovedNick({ id: a.nickId })) {
        a.nickId = '';
      }
      if (a.model && store.isLegacyRemovedModel({ id: a.model })) {
        a.model = '';
      }
      if (!a.nickId && a.model) {
        a.nickId = store.bestNickForModel(a.model) || store.defaultFirstNickId();
      } else if (!a.nickId && !a.model) {
        a.nickId = store.defaultFirstNickId();
      }
      if (a.nickId) {
        const nick = store.findNick(a.nickId);
        const { avail, exhausted } = store.modelsForNickByTier(nick);
        const belongsToNick = avail.some((m) => m.id === a.model) || exhausted.some((m) => m.id === a.model);
        if (!a.model || !belongsToNick || (!task.id && !avail.some((m) => m.id === a.model))) {
          a.model = store.defaultModelForNick(a.nickId);
        }
      }
    });
  }

  function blankTask(initialNickId = '') {
    const S = store.state;
    const firstNick = initialNickId || store.defaultFirstNickId();
    const firstModel = store.defaultModelForNick(firstNick);
    return {
      id: null,
      title: '',
      project: S.ag.conversationsDir || '',
      goal: '',
      agents: [{ name: '', nickId: firstNick, model: firstModel, mission: '' }],
      codexReview: true,
      status: 'todo',
      chatMode: 'new',
      conversationId: null,
      secondarySessions: [],
      agentStates: {},
    };
  }

  function applySavedToCurrent(saved) {
    const S = store.state;
    if (!S.current || !saved) return;
    S.current.id = saved.id;
    S.current.title = saved.title || '';
    S.current.project = saved.project || S.ag.conversationsDir || '';
    S.current.goal = saved.goal || '';
    S.current.codexReview = saved.codexReview !== false;
    S.current.status = saved.status || 'todo';
    S.current.conversationId = saved.conversationId || null;
    S.current.chatMode = saved.chatMode || (saved.conversationId ? 'existing' : 'new');
    S.current.secondarySessions = Array.isArray(saved.secondarySessions) ? saved.secondarySessions : [];
    S.current.agentStates = saved.agentStates && typeof saved.agentStates === 'object' ? saved.agentStates : {};
    S.current.createdAt = saved.createdAt || S.current.createdAt;
    S.current.updatedAt = saved.updatedAt || S.current.updatedAt;
    const nextAgents = Array.isArray(saved.agents) ? saved.agents : [];
    S.current.agents = nextAgents.map((sa) => ({
      name: sa.name || '',
      nickId: sa.nickId || '',
      model: sa.model || '',
      mission: sa.mission || '',
    }));
    ensureAgentNickDefaults(S.current);
  }

  function syncDispatchButtonLabel() {
    const S = store.state;
    const dispatchBtn = $('#d-dispatch');
    if (!dispatchBtn) return;
    setBtnContent(
      dispatchBtn,
      'bolt',
      S.ag.connected
        ? i18n.tx(S.lang, 'Chốt giao việc · Đẩy thẳng Chat AG', 'Giao việc · Đẩy thẳng Chat AG')
        : i18n.tx(S.lang, 'Chốt giao việc · Copy Prompt', 'Giao việc · Copy Prompt')
    );
  }

  function renderConvSelector() {
    const S = store.state;
    const t = S.current;
    if (!t) return;
    const isExisting = t.chatMode === 'existing' || Boolean(t.conversationId);
    $('#d-mode-new').classList.toggle('active', !isExisting);
    $('#d-mode-existing').classList.toggle('active', isExisting);
    $('#d-conv-existing-wrap').hidden = !isExisting;

    const sel = $('#d-link');
    const convs = Array.isArray(S.agConvs) ? S.agConvs : [];
    const options = [];
    options.push(
      h(
        'option',
        { value: '' },
        convs.length
          ? i18n.tx(S.lang, '— Chọn một phiên chat hiện có trong Antigravity —', '— Chọn cuộc trò chuyện hiện có —')
          : i18n.tx(S.lang, '— Chưa thấy file chat nào trong folder conversations —', '— Chưa có cuộc trò chuyện nào —')
      )
    );

    convs.forEach((c) => {
      const prefix = c.isSwarm ? '[Swarm] ' : c.isSubagent ? '[Worker] ' : '';
      const label = `${prefix}${c.title} · ${i18n.fmtTime(c.updatedAt)} · (${c.convId.slice(0, 8)})`;
      options.push(h('option', { value: c.convId }, label));
    });

    if (t.conversationId && !convs.some((c) => c.convId === t.conversationId)) {
      options.push(h('option', { value: t.conversationId }, `Chat đã gắn (${t.conversationId})`));
    }

    setChildren(sel, ...options);
    sel.value = t.conversationId || '';

    const hint = $('#d-conv-hint');
    if (hint) {
      if (isExisting && t.conversationId) {
        hint.textContent = S.ag.connected
          ? i18n.tx(
              S.lang,
              `Đang gắn phiên chat AG (${t.conversationId.slice(0, 8)}): bấm "Chốt giao việc · Đẩy thẳng Chat AG" để bơm thẳng lệnh vào đúng cuộc chat này!`,
              `Đã chọn cuộc trò chuyện (${t.conversationId.slice(0, 8)}): bấm Giao việc để gửi thẳng prompt vào phiên chat hiện có.`
            )
          : i18n.tx(
              S.lang,
              `Đang gắn phiên chat AG (${t.conversationId.slice(0, 8)}). Bấm Copy prompt hoặc mở Antigravity để đẩy trực tiếp.`,
              `Đã chọn cuộc trò chuyện (${t.conversationId.slice(0, 8)}).`
            );
      } else if (isExisting) {
        hint.textContent = i18n.tx(
          S.lang,
          'Chọn một phiên chat hiện có từ danh sách trên để đẩy thẳng lệnh vào phiên đó.',
          'Chọn một cuộc trò chuyện hiện có từ danh sách trên.'
        );
      } else {
        hint.textContent = S.ag.connected
          ? i18n.tx(
              S.lang,
              'Chế độ Tạo chat mới: bấm "Chốt giao việc · Đẩy thẳng Chat AG" sẽ tự tạo cuộc chat mới và đẩy prompt chạy ngay trong Antigravity!',
              'Chế độ tạo chat mới: bấm Giao việc để tự mở cuộc trò chuyện mới và gửi prompt vào Antigravity.'
            )
          : i18n.tx(
              S.lang,
              'Chế độ Tạo chat mới: nếu Antigravity đang mở, app sẽ tự dò Daemon để đẩy thẳng; ngược lại sẽ copy sẵn vào clipboard.',
              'Chế độ tạo chat mới: tự động kết nối Antigravity Daemon hoặc sao chép prompt vào clipboard.'
            );
      }
    }
  }

  function renderSecondarySessionChips(task) {
    const sessions = Array.isArray(task && task.secondarySessions) ? task.secondarySessions.filter(Boolean) : [];
    if (!sessions.length) return null;
    return h(
      'div',
      { class: 'dual-ag-sessions' },
      ...sessions.map((s) => {
        const cls = s.error ? 'error' : s.status === 'done' ? 'done' : s.pushed ? 'pushed' : '';
        const who = s.email || s.nickId || 'AG phụ';
        const stLabel = s.error ? `Lỗi: ${s.error}` : s.status === 'done' ? 'Đã xong' : s.pushed ? 'Đã bơm RPC' : 'Đang chờ';
        const convShort = s.conversationId ? ` · ${String(s.conversationId).slice(0, 8)}` : '';
        const pidTxt = s.daemonPid ? ` · PID ${s.daemonPid}` : '';
        return h('span', { class: `dual-ag-session-chip ${cls}`.trim() }, `${who}: ${stLabel}${convShort}${pidTxt}`);
      })
    );
  }

  function buildAutoDualToggleControl() {
    const S = store.state;
    const cb = h('input', {
      id: 'd-auto-dual-ag',
      type: 'checkbox',
      checked: Boolean(S.autoLaunchSecondary),
    });
    cb.addEventListener('change', (e) => {
      S.autoLaunchSecondary = Boolean(e.target.checked);
      try {
        localStorage.setItem('agy_auto_launch_secondary', S.autoLaunchSecondary ? '1' : '0');
      } catch {
        // ignore
      }
      renderDualAgNotice();
    });
    return h(
      'div',
      { class: 'dual-ag-toggle-row' },
      h(
        'label',
        { class: 'dual-ag-toggle', for: 'd-auto-dual-ag' },
        cb,
        h('span', { id: 'lbl-auto-dual-ag' }, 'Tự bật & đẩy cả 2 cửa sổ AG')
      )
    );
  }

  function renderDualAgNotice() {
    const S = store.state;
    const accountsView = AGY.accountsView;
    const noticeEl = $('#d-dual-ag-notice');
    if (!noticeEl) return;
    if (!S.current) {
      noticeEl.hidden = true;
      setChildren(noticeEl);
      return;
    }

    const info = store.planTaskAgWindows(S.current);
    const sessionChips = renderSecondarySessionChips(S.current);

    if (info.hasDualGoogle && info.acc1 && info.secondaryAgNicks.length > 0) {
      const v1 = store.cockpitNickView(info.acc1);
      const sec0 = info.secondaryAgNicks[0];
      const v2 = store.cockpitNickView(sec0);
      const extraSuffix = info.secondaryAgNicks.length > 1 ? ` (+${info.secondaryAgNicks.length - 1} nick phụ)` : '';
      const modeHeadline = S.autoLaunchSecondary
        ? 'Tự động đăng nhập sẵn & đẩy thẳng song song đa cửa sổ AG: '
        : i18n.tx(S.lang, 'Đang ghép 2 tài khoản Google khác nhau (thủ công): ', 'Đang ghép 2 tài khoản Google: ');
      const descText = S.autoLaunchSecondary
        ? `${v1.primaryTitle} (Acc #1) đẩy vào Chat AG chính; ${v2.primaryTitle}${extraSuffix} (Acc #2) sẽ tự bơm OAuth vào state.vscdb, mở cửa sổ riêng & đẩy RPC song song (hoặc dùng Mở cửa sổ riêng / Copy riêng AG #2).`
        : `${v1.primaryTitle} (Acc #1) đẩy vào Chat AG chính; ${v2.primaryTitle}${extraSuffix} (Acc #2) chạy độc lập trên cửa sổ riêng (bấm Mở cửa sổ riêng & Copy riêng AG #2).`;

      const openSecBtn = h('button', {
        type: 'button',
        class: 'btn small',
        title: i18n.tx(S.lang, `Mở ngay cửa sổ độc lập cho ${v2.primaryTitle}`, `Mở cửa sổ riêng cho ${v2.primaryTitle}`),
      });
      setBtnContent(openSecBtn, 'external', 'Mở cửa sổ riêng');
      openSecBtn.addEventListener('click', () => accountsView && accountsView.handleOpenNick(sec0, openSecBtn));

      const copySecBtn = h('button', {
        type: 'button',
        class: 'btn small q-ag2-btn',
        title: i18n.tx(S.lang, `Copy phần prompt dành riêng cho ${v2.primaryTitle}`, `Copy prompt riêng cho ${v2.primaryTitle}`),
      });
      setBtnContent(copySecBtn, 'copy', 'Copy riêng AG #2');
      copySecBtn.addEventListener('click', () => copySecondaryAgPrompt(sec0.id));

      noticeEl.className = 'dual-ag-notice is-dual';
      noticeEl.hidden = false;
      setChildren(
        noticeEl,
        h(
          'div',
          { class: 'dual-ag-notice-body' },
          iconSvg('window', 'dual-ag-ic', 15),
          h(
            'div',
            { class: 'dual-ag-text' },
            h('div', {}, h('strong', {}, modeHeadline), descText),
            buildAutoDualToggleControl(),
            sessionChips
          )
        ),
        h('div', { class: 'dual-ag-actions' }, openSecBtn, copySecBtn)
      );
      return;
    }

    if (!info.acc1 && info.secondaryAgNicks.length > 0) {
      const sec0 = info.secondaryAgNicks[0];
      const v2 = store.cockpitNickView(sec0);
      const extraSuffix = info.secondaryAgNicks.length > 1 ? ` (+${info.secondaryAgNicks.length - 1} cửa sổ phụ)` : '';
      const openSecBtn = h('button', {
        type: 'button',
        class: 'btn small',
        title: i18n.tx(S.lang, `Mở ngay cửa sổ độc lập cho ${v2.primaryTitle}`, `Mở cửa sổ riêng cho ${v2.primaryTitle}`),
      });
      setBtnContent(openSecBtn, 'external', 'Mở cửa sổ riêng');
      openSecBtn.addEventListener('click', () => accountsView && accountsView.handleOpenNick(sec0, openSecBtn));

      const copySecBtn = h('button', {
        type: 'button',
        class: 'btn small q-ag2-btn',
        title: i18n.tx(S.lang, 'Copy prompt riêng cho cửa sổ Antigravity độc lập', 'Copy prompt riêng cho cửa sổ độc lập'),
      });
      setBtnContent(copySecBtn, 'copy', 'Copy riêng AG #2');
      copySecBtn.addEventListener('click', () =>
        copySecondaryAgPrompt(info.secondaryAgNicks.length === 1 ? sec0.id : null)
      );

      const isolatedHeadline = S.autoLaunchSecondary
        ? `${v2.primaryTitle}${extraSuffix} · Tự động đăng nhập sẵn & đẩy thẳng song song đa cửa sổ AG: `
        : `${v2.primaryTitle}${extraSuffix}: `;
      const isolatedDesc = S.autoLaunchSecondary && v2.canAutoSeedWindow
        ? 'Sẽ tự bơm OAuth vào cửa sổ Antigravity độc lập & đẩy prompt qua RPC (vẫn hỗ trợ Mở cửa sổ riêng & Copy riêng AG #2).'
        : i18n.tx(
            S.lang,
            'Hồ sơ cửa sổ Antigravity cô lập (--user-data-dir riêng, không chuyển qua phiên chính) — bấm Mở cửa sổ riêng & Copy riêng AG #2 để chạy.',
            'Hồ sơ chạy trên cửa sổ Antigravity độc lập — bấm Mở cửa sổ riêng và Copy riêng AG #2.'
          );

      noticeEl.className = 'dual-ag-notice is-dual';
      noticeEl.hidden = false;
      setChildren(
        noticeEl,
        h(
          'div',
          { class: 'dual-ag-notice-body' },
          iconSvg('window', 'dual-ag-ic', 15),
          h(
            'div',
            { class: 'dual-ag-text' },
            h('div', {}, h('strong', {}, isolatedHeadline), isolatedDesc),
            buildAutoDualToggleControl(),
            sessionChips
          )
        ),
        h('div', { class: 'dual-ag-actions' }, openSecBtn, copySecBtn)
      );
      return;
    }

    if (info.singleCockpitNick) {
      const only = info.singleCockpitNick;
      const sv = store.cockpitNickView(only);
      const singleMsg = only.isCurrent
        ? i18n.tx(
            S.lang,
            'Tài khoản Google đang kích hoạt trên phiên chính — bấm Chốt giao việc sẽ đẩy thẳng vào Chat AG.',
            'Tài khoản Google đang kích hoạt — bấm Giao việc sẽ đẩy thẳng vào Chat AG.'
          )
        : only.cockpitAccountId || only.canSwitchAndPin || only.canActivate
        ? i18n.tx(
            S.lang,
            'App sẽ tự kích hoạt tài khoản này qua Cockpit Tools trước khi đẩy thẳng vào Chat AG.',
            'Ứng dụng sẽ tự kích hoạt tài khoản này qua Cockpit Tools trước khi đẩy thẳng vào Chat AG.'
          )
        : i18n.tx(
            S.lang,
            'Đang dùng 1 hồ sơ Antigravity trên cửa sổ chính — bấm Chốt giao việc để đẩy thẳng vào Chat AG.',
            'Đang dùng 1 hồ sơ Antigravity trên cửa sổ chính.'
          );
      noticeEl.className = 'dual-ag-notice is-cockpit-single';
      noticeEl.hidden = false;
      setChildren(
        noticeEl,
        h(
          'div',
          { class: 'dual-ag-notice-body' },
          iconSvg('bolt', 'dual-ag-ic', 15),
          h(
            'div',
            { class: 'dual-ag-text' },
            h('div', {}, h('strong', {}, `${sv.primaryTitle}${sv.planTier ? ` · ${sv.planTier}` : ''}: `), singleMsg)
          )
        )
      );
      return;
    }

    noticeEl.hidden = true;
    setChildren(noticeEl);
  }

  function syncAg2CopyButton() {
    const S = store.state;
    const ag2Btn = $('#d-copy-ag2');
    if (!ag2Btn || !S.current) return;
    const agProfiles = store.agProfileNicksInTask(S.current);
    ag2Btn.hidden = agProfiles.length === 0;
    renderDualAgNotice();
    if (!agProfiles.length) return;
    if (agProfiles.length === 1) {
      const v = store.cockpitNickView(agProfiles[0]);
      setBtnContent(ag2Btn, 'copy', 'Copy riêng AG #2');
      ag2Btn.title = i18n.tx(
        S.lang,
        `Copy phần prompt dành riêng cho cửa sổ Google phụ (${v.primaryTitle})`,
        `Copy prompt riêng cho cửa sổ độc lập (${v.primaryTitle})`
      );
    } else {
      const names = agProfiles.map((n) => store.cockpitNickView(n).primaryTitle).join(', ');
      setBtnContent(ag2Btn, 'copy', i18n.tx(S.lang, `Copy riêng ${agProfiles.length} cửa sổ AG phụ`, `Copy riêng (${agProfiles.length} cửa sổ AG)`));
      ag2Btn.title = i18n.tx(
        S.lang,
        `Copy các khối prompt tách riêng cho ${agProfiles.length} cửa sổ Google phụ: ${names}`,
        `Copy prompt tách riêng cho từng cửa sổ độc lập: ${names}`
      );
    }
  }

  function pickReadyNickForAgent(nickId) {
    const S = store.state;
    if (!S.current) return;
    const nick = store.findNick(nickId);
    if (!nick) return;
    const bestModel = store.defaultModelForNick(nickId);
    const emptyAgent = S.current.agents.find(
      (a) => !a.nickId || !store.findNick(a.nickId) || !store.cockpitNickView(store.findNick(a.nickId)).canAssignTask || !a.model
    );
    if (emptyAgent) {
      emptyAgent.nickId = nickId;
      emptyAgent.model = bestModel;
      if (!emptyAgent.name || /^(gpt|gemini|claude|codex|other|agent)-\d+$/.test(emptyAgent.name)) {
        emptyAgent.name = '';
      }
    } else {
      S.current.agents.push({
        name: '',
        nickId,
        model: bestModel,
        mission: '',
      });
    }
    setDirty(true);
    $('#d-avail').textContent = store.availSummaryText();
    renderAgents();
    syncAg2CopyButton();
  }

  function addAgentTile() {
    const S = store.state;
    if (!S.current) return;
    const usedIds = S.current.agents.map((a) => a.nickId).filter(Boolean);
    const nId = store.defaultFirstNickId(usedIds);
    S.current.agents.push({ name: '', nickId: nId, model: store.defaultModelForNick(nId), mission: '' });
    setDirty(true);
    renderAgents();
    syncAg2CopyButton();
  }

  function updateDrawerReadyNickChips() {
    const S = store.state;
    const chipsHost = $('#d-ready-nicks-chips');
    if (!chipsHost || !S.current) return;
    $('#d-avail').textContent = store.availSummaryText();

    const readyViews = store.readyViewsMatchingThreshold(S.readyMinPct);
    if (!readyViews.length) {
      setChildren(
        chipsHost,
        h(
          'span',
          { class: 'muted small' },
          S.nicks.length
            ? i18n.tx(
                S.lang,
                `Không có nick nào có hạn mức 5h ${i18n.formatReadyMinLabel(S.readyMinPct)}. Bấm mốc "Mọi nick >0%" ở trên hoặc qua tab Tài khoản làm mới.`,
                `Không có tài khoản nào đạt ngưỡng hạn mức ${i18n.formatReadyMinLabel(S.readyMinPct)}.`
              )
            : i18n.tx(S.lang, 'Chưa có nick nào Sẵn sàng — mở tab Tài khoản để đăng nhập.', 'Chưa có tài khoản sẵn sàng.')
        )
      );
      return;
    }

    const countByNick = new Map();
    (S.current.agents || []).forEach((a) => {
      if (a.nickId) countByNick.set(a.nickId, (countByNick.get(a.nickId) || 0) + 1);
    });

    setChildren(
      chipsHost,
      ...readyViews.map((v) => {
        const assignedCount = countByNick.get(v.nick.id) || 0;
        return h(
          'button',
          {
            type: 'button',
            class: `ready-nick-pill ${assignedCount > 0 ? 'is-picked' : ''}`.trim(),
            title: i18n.tx(
              S.lang,
              `Bấm để gán Agent chạy bằng ${v.primaryTitle} (${v.planTier || v.platformLabel} · ${v.readyQuotaPct}% · ${v.availModels.length} model)`,
              `Gán Agent chạy trên ${v.primaryTitle} (${v.readyQuotaPct}%)`
            ),
            onclick: () => pickReadyNickForAgent(v.nick.id),
          },
          h('span', { class: `dot-ready ${v.isReady ? '' : 'cockpit-only'}`.trim() }),
          h('span', { class: 'rn-email' }, v.primaryTitle),
          v.planTier ? planBadgeEl(v.planTier) : null,
          h('span', { class: 'rn-pct' }, `${v.readyQuotaPct}%`),
          assignedCount > 0 ? h('span', { class: 'rn-count' }, `x${assignedCount}`) : iconSvg('plus')
        );
      })
    );
  }

  function renderReadyNicksQuickBar() {
    const S = store.state;
    const bar = $('#d-ready-nicks');
    if (!bar) return;
    if (!S.current) {
      setChildren(bar);
      return;
    }
    if (!$('#d-ready-range')) {
      setChildren(
        bar,
        h(
          'div',
          { class: 'ready-nicks-top' },
          h('span', { class: 'ready-nicks-title' }, i18n.tx(S.lang, 'Chọn nhanh Nick sẵn sàng theo gói & hạn mức:', 'Chọn nhanh Nick sẵn sàng:')),
          buildReadyRangeControl('d-ready-range', 'd-ready-range-val')
        ),
        h('div', { id: 'd-ready-nicks-chips', class: 'ready-nicks-chips' })
      );
    }
    updateDrawerReadyNickChips();
  }

  function renderAgents() {
    const S = store.state;
    renderReadyNicksQuickBar();
    renderDualAgNotice();
    const wrap = $('#d-agents');
    if (!wrap) return;
    if (!S.current) {
      setChildren(wrap);
      return;
    }
    applyTileScale(S.tileScale, { save: false });

    const dualInfo = store.analyzeTaskGoogleAccounts(S.current);
    const secondaryNickIds = new Set(dualInfo.secondaryAgNicks.map((n) => n.id));
    const tileApi = AGY.agentTile;
    const tiles = S.current.agents.map((a, i) =>
      tileApi.renderAgentTile(a, i, {
        task: S.current,
        dualInfo,
        secondaryNickIds,
        onDirty: () => setDirty(true),
        onRerender: () => renderAgents(),
        onSyncAg2: () => syncAg2CopyButton(),
        onCopySecondary: (nickId) => copySecondaryAgPrompt(nickId),
      })
    );

    const readyCount = store.readyViewsMatchingThreshold(S.readyMinPct).length;
    const addTile = tileApi.renderAddAgentTile(readyCount, () => addAgentTile());
    setChildren(wrap, ...tiles, addTile);
  }

  function renderErrors(errors) {
    const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
    const el = $('#d-errors');
    if (!el) return;
    setChildren(el, ...(list.length ? [h('div', { class: 'msg' }, h('ul', {}, list.map((e) => h('li', {}, e))))] : []));
  }

  function fillDrawer() {
    const S = store.state;
    const t = S.current;
    if (!t) return;
    $('#d-status-pill').textContent = i18n.statusLabel(t.status, S.lang);
    $('#d-title').value = t.title || '';
    $('#d-project').value = t.project || S.ag.conversationsDir || '';
    $('#d-goal').value = t.goal || '';
    $('#d-codex').checked = t.codexReview;
    renderErrors([]);
    $('#d-avail').textContent = store.availSummaryText();
    renderConvSelector();
    renderAgents();

    const statusBtn = $('#d-status');
    setBtnContent(
      statusBtn,
      t.status === 'done' ? 'refresh' : 'check',
      t.status === 'done' ? i18n.tx(S.lang, 'Mở chạy lại', 'Mở lại') : i18n.tx(S.lang, 'Chốt xong', 'Đánh dấu xong')
    );
    statusBtn.hidden = !t.id || t.status === 'todo';

    $('#d-delete').hidden = !t.id;
    $('#d-delete').disabled = Boolean(S.dispatching);
    resetDeleteConfirm();

    syncAg2CopyButton();

    const copyBtn = $('#d-copy');
    if (copyBtn && !copyBtn.classList.contains('copied')) {
      setBtnContent(copyBtn, 'copy', 'Copy prompt');
    }

    syncDispatchButtonLabel();
    setupChat();
  }

  function syncDrawerScalars() {
    const S = store.state;
    const t = S.current;
    if (!t) return;
    t.title = $('#d-title').value.trim();
    t.project = $('#d-project').value.trim() || S.ag.conversationsDir || '';
    t.goal = $('#d-goal').value.trim();
    t.codexReview = $('#d-codex').checked;
  }

  function snapshotTaskFromDrawer({ autoFillDefaults = false } = {}) {
    const S = store.state;
    if (!S.current) return null;
    syncDrawerScalars();
    const t = S.current;
    const agents = (Array.isArray(t.agents) ? t.agents : []).map((a) => {
      let nickId = a.nickId ? String(a.nickId).trim() : '';
      let model = String(a.model || '').trim();
      if (autoFillDefaults) {
        if (!nickId && model) nickId = store.bestNickForModel(model);
        if (!nickId && !model) nickId = store.defaultFirstNickId();
        if (nickId && !model) model = store.defaultModelForNick(nickId);
      }
      return {
        name: String(a.name || '').trim(),
        nickId: nickId || null,
        model,
        mission: String(a.mission || '').trim(),
      };
    });

    return {
      id: t.id || null,
      title: t.title,
      project: t.project || S.ag.conversationsDir || '',
      goal: t.goal,
      codexReview: Boolean(t.codexReview),
      status: t.status || 'todo',
      chatMode: t.chatMode || (t.conversationId ? 'existing' : 'new'),
      conversationId: t.chatMode === 'new' ? null : t.conversationId || null,
      secondarySessions: Array.isArray(t.secondarySessions) ? t.secondarySessions : undefined,
      createdAt: t.createdAt || undefined,
      updatedAt: t.updatedAt || undefined,
      agents,
    };
  }

  function openDrawer(id, opts = {}) {
    const S = store.state;
    const drawerEl = $('#drawer');
    const wasClosed = !drawerEl || drawerEl.hidden;
    if (wasClosed) {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement &&
        (!drawerEl || !drawerEl.contains(active))
      ) {
        lastDrawerTrigger = active;
        const cardHost = active.closest('[data-task-id]');
        lastDrawerTriggerTaskId = cardHost ? cardHost.dataset.taskId || null : null;
        lastDrawerTriggerId = active.id || null;
      } else {
        lastDrawerTrigger = null;
        lastDrawerTriggerTaskId = null;
        lastDrawerTriggerId = null;
      }
    }
    S.drawerToken += 1;
    const found = id ? S.tasks.find((x) => x.id === id) : null;
    const base = found || blankTask(opts.initialNickId || '');
    S.current = JSON.parse(JSON.stringify(base));
    if (!S.current.project && S.ag.conversationsDir) {
      S.current.project = S.ag.conversationsDir;
    }
    S.current.chatMode = S.current.conversationId ? 'existing' : S.current.chatMode || 'new';
    ensureAgentNickDefaults(S.current);
    S.lastSeq = 0;
    resetDeleteConfirm();
    setDirty(Boolean(opts.initialNickId));
    if (S.view === 'office') {
      const hideFn = getBridgeFn('officeHide');
      if (hideFn) hideFn();
    }
    applyDrawerSize(S.drawerSize.width, S.drawerSize.height, { preset: S.drawerSize.preset, save: false });
    applyTileScale(S.tileScale, { save: false });
    $('#drawer-backdrop').hidden = false;
    if (drawerEl) drawerEl.hidden = false;
    fillDrawer();
    if (AGY.app && typeof AGY.app.loadAgConversations === 'function') {
      AGY.app.loadAgConversations(S.current.project);
    }
    if (AGY.boardView) AGY.boardView.renderBoard();
    const titleInput = $('#d-title');
    if (titleInput) titleInput.focus({ preventScroll: true });
  }

  function openTaskWithNick(nickId) {
    const S = store.state;
    const nick = store.findNick(nickId);
    if (!nick) return;
    if (!$('#drawer-backdrop').hidden && !confirmDiscardIfDirty()) return;
    const hideFn = getBridgeFn('officeHide');
    if (hideFn) hideFn();
    if (AGY.app && typeof AGY.app.view === 'function') AGY.app.view('board');
    openDrawer(null, { initialNickId: nick.id });
    const v = store.cockpitNickView(nick);
    toast(i18n.tx(S.lang, `Đã mở Việc mới với nick ${v.primaryTitle} (${v.planTier || v.platformLabel})`, `Đã chọn sẵn tài khoản ${v.primaryTitle}`));
  }

  function closeDrawer() {
    const S = store.state;
    const drawerEl = $('#drawer');
    const wasOpen = Boolean(drawerEl && !drawerEl.hidden);
    S.drawerToken += 1;
    if (drawerEl) drawerEl.hidden = true;
    $('#drawer-backdrop').hidden = true;
    S.current = null;
    renderDualAgNotice();
    setDirty(false);
    resetDeleteConfirm();
    clearTimeout(S.timers.chat);
    if (AGY.boardView) AGY.boardView.renderBoard();
    if (S.view === 'office' && S.office && S.office.running && $('#theme-pop').hidden && AGY.officeView) {
      AGY.officeView.placeOffice();
    }
    if (wasOpen) {
      let target = null;
      const isVis = AGY.topbar && AGY.topbar.isElementVisible;
      if (isVis && isVis(lastDrawerTrigger) && !lastDrawerTrigger.disabled) {
        target = lastDrawerTrigger;
      } else if (lastDrawerTriggerTaskId) {
        const cardMatch = Array.from(document.querySelectorAll('.card[data-task-id]')).find(
          (c) => c.dataset.taskId === lastDrawerTriggerTaskId
        );
        if (isVis && isVis(cardMatch)) target = cardMatch;
      } else if (lastDrawerTriggerId) {
        const byId = document.getElementById(lastDrawerTriggerId);
        if (isVis && isVis(byId) && !byId.disabled) target = byId;
      }
      lastDrawerTrigger = null;
      lastDrawerTriggerTaskId = null;
      lastDrawerTriggerId = null;
      if (target) {
        target.focus({ preventScroll: true });
      }
    }
  }

  function setChatMode(mode) {
    const S = store.state;
    if (!S.current) return;
    const next = mode === 'existing' ? 'existing' : 'new';
    S.current.chatMode = next;
    if (next === 'new') {
      S.current.conversationId = null;
    } else if (!S.current.conversationId && S.agConvs.length) {
      const firstUserChat = S.agConvs.find((c) => !c.isSubagent) || S.agConvs[0];
      if (firstUserChat) S.current.conversationId = firstUserChat.convId;
    }
    setDirty(true);
    renderConvSelector();
    syncDispatchButtonLabel();
    setupChat();
  }

  async function saveSnapshot(snap, reqToken, origIdRef, snapRev) {
    const S = store.state;
    const saved = await callBridge('saveTask', snap);
    if (AGY.app && typeof AGY.app.loadTasks === 'function') await AGY.app.loadTasks();
    const stillSame = Boolean(S.current) && S.drawerToken === reqToken && S.current.id === origIdRef.id;
    if (stillSame) {
      if (!origIdRef.id) {
        S.current.id = saved.id;
        origIdRef.id = saved.id;
      }
      if (S.editRev === snapRev) {
        applySavedToCurrent(saved);
        setDirty(false);
      }
    }
    return saved;
  }

  async function validateSnapshot(snap, reqToken, origIdRef) {
    const S = store.state;
    const v = await callBridge('validateTask', snap);
    if (S.current && S.drawerToken === reqToken && S.current.id === origIdRef.id) {
      renderErrors(v.ok ? [] : v.errors);
    }
    return v;
  }

  async function saveDraft() {
    const S = store.state;
    if (S.saving || S.dispatching || !S.current) return;
    const reqToken = S.drawerToken;
    const origIdRef = { id: S.current.id };
    const snapRev = S.editRev;
    const snap = snapshotTaskFromDrawer({ autoFillDefaults: false });
    if (!snap) return;

    S.saving = true;
    const btn = $('#d-save');
    btn.disabled = true;
    try {
      await saveSnapshot(snap, reqToken, origIdRef, snapRev);
      if (S.current && S.drawerToken === reqToken && S.current.id === origIdRef.id) {
        if (S.editRev === snapRev) fillDrawer();
        else $('#d-delete').hidden = !S.current.id;
      }
      toast(i18n.tx(S.lang, 'Đã lưu nháp.', 'Đã lưu việc'));
    } catch (e) {
      toast(e.message || 'Không lưu được việc');
    } finally {
      S.saving = false;
      btn.disabled = false;
    }
  }

  async function copyPrompt() {
    const S = store.state;
    if (S.saving || S.dispatching || !S.current) return;
    const reqToken = S.drawerToken;
    const origIdRef = { id: S.current.id };
    const snapRev = S.editRev;
    const snap = snapshotTaskFromDrawer({ autoFillDefaults: true });
    if (!snap) return;

    S.saving = true;
    const btn = $('#d-copy');
    btn.disabled = true;
    try {
      const saved = await saveSnapshot(snap, reqToken, origIdRef, snapRev);
      const v = await validateSnapshot(saved, reqToken, origIdRef).catch(() => ({ ok: true, errors: [] }));
      const promptText = await callBridge('taskPrompt', saved);
      await writeClipboardReliable(promptText);

      if (S.current && S.drawerToken === reqToken && S.current.id === origIdRef.id && S.editRev === snapRev) {
        fillDrawer();
      }

      setBtnContent(btn, 'check', i18n.tx(S.lang, 'Đã copy xong!', 'Đã copy!'));
      btn.classList.add('copied');
      clearTimeout(S.timers.copyBtn);
      S.timers.copyBtn = setTimeout(() => {
        btn.classList.remove('copied');
        setBtnContent(btn, 'copy', 'Copy prompt');
      }, 2200);

      if (v && !v.ok && Array.isArray(v.errors) && v.errors.length) {
        toast(i18n.tx(S.lang, 'Đã copy prompt (có lưu ý kiểm tra ở khung trên).', 'Đã copy prompt (kèm lưu ý kiểm tra).'));
      } else {
        toast(
          saved.conversationId
            ? i18n.tx(S.lang, 'Đã copy prompt! Qua Antigravity dán vào phiên chat đã chọn.', 'Đã copy prompt cho cuộc trò chuyện đã chọn.')
            : i18n.tx(S.lang, 'Đã copy prompt! Mở chat mới trong Antigravity rồi dán vào.', 'Đã copy prompt. Dán vào chat Antigravity.')
        );
      }
      return promptText;
    } catch (e) {
      toast(e.message || 'Không copy được prompt');
    } finally {
      S.saving = false;
      btn.disabled = false;
    }
  }

  async function copySecondaryAgPromptForTask(rawTask, targetNickId = null, btn = null) {
    const S = store.state;
    if (!rawTask) return;
    if (btn) btn.disabled = true;
    const snap = JSON.parse(JSON.stringify(rawTask));
    ensureAgentNickDefaults(snap);
    const info = store.planTaskAgWindows(snap);
    const secNicks = info.secondaryAgNicks;
    const specificId = typeof targetNickId === 'string' && targetNickId ? targetNickId : null;
    try {
      const hasSecondaryChannel = Boolean(getBridgeFn('secondaryAgPrompt'));
      let text = null;
      if (hasSecondaryChannel) {
        text = await callBridge('secondaryAgPrompt', snap, specificId);
      } else if (secNicks.length > 0) {
        const allowedIds = new Set(specificId ? [specificId] : secNicks.map((n) => n.id));
        const secTask = {
          ...snap,
          agents: (snap.agents || []).filter((a) => a && allowedIds.has(a.nickId)),
        };
        if (secTask.agents.length) {
          text = await callBridge('taskPrompt', secTask);
        }
      }
      if (!text) {
        toast(i18n.tx(S.lang, 'Chưa có agent nào gắn vào cửa sổ Antigravity phụ (AG #2).', 'Chưa có agent dùng cửa sổ Antigravity phụ.'));
        return;
      }
      await writeClipboardReliable(text);
      if (specificId) {
        const targetNick = store.findNick(specificId);
        const label = targetNick ? store.cockpitNickView(targetNick).primaryTitle : specificId;
        toast(i18n.tx(S.lang, `Đã copy prompt riêng cho cửa sổ độc lập ${label}!`, `Đã copy prompt riêng cho cửa sổ ${label}.`));
      } else if (secNicks.length >= 2) {
        const names = secNicks.map((n) => store.cockpitNickView(n).primaryTitle).join(', ');
        toast(
          i18n.tx(
            S.lang,
            `Đã copy ${secNicks.length} khối prompt tách riêng (${names}) — dán từng khối vào đúng cửa sổ AG tương ứng!`,
            `Đã copy prompt tách riêng cho ${secNicks.length} cửa sổ Antigravity độc lập (${names}).`
          )
        );
      } else {
        const onlyLabel = secNicks[0] ? store.cockpitNickView(secNicks[0]).primaryTitle : 'Antigravity #2';
        toast(i18n.tx(S.lang, `Đã copy phần prompt riêng cho cửa sổ độc lập ${onlyLabel}!`, `Đã copy prompt riêng cho ${onlyLabel}.`));
      }
    } catch (e) {
      toast(e.message || 'Không copy được prompt AG phụ');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function copySecondaryAgPrompt(targetNickId = null) {
    if (!store.state.current) return;
    const snap = snapshotTaskFromDrawer({ autoFillDefaults: true });
    if (!snap) return;
    await copySecondaryAgPromptForTask(snap, targetNickId, null);
  }

  async function dispatch() {
    const S = store.state;
    const boardView = AGY.boardView;
    if (S.dispatching || S.saving || !S.current) return;
    const reqToken = S.drawerToken;
    const origIdRef = { id: S.current.id };
    const wasNewTask = !S.current.id;
    const snapRev = S.editRev;
    const snap = snapshotTaskFromDrawer({ autoFillDefaults: true });
    if (!snap) return;
    const isStillCurrent = () => Boolean(S.current) && S.drawerToken === reqToken && S.current.id === origIdRef.id;

    S.dispatching = true;
    resetDeleteConfirm();
    const btn = $('#d-dispatch');
    const delBtn = $('#d-delete');
    btn.disabled = true;
    delBtn.disabled = true;
    try {
      const v = await validateSnapshot(snap, reqToken, origIdRef);
      if (!v.ok) {
        toast(v.errors[0] || i18n.tx(S.lang, 'Kiểm tra lại thông tin trước khi chốt giao việc.', 'Vui lòng điền đủ thông tin trước khi giao việc.'));
        return;
      }
      const saved = await saveSnapshot(snap, reqToken, origIdRef, snapRev);
      const res = await boardView.performAgDispatch(saved);
      const winPlan = store.planTaskAgWindows(saved);
      const primaryConvId =
        (res && res.primary && res.primary.conversationId) ||
        (res && res.conversationId) ||
        saved.conversationId ||
        null;
      const secSessions =
        (res && Array.isArray(res.secondary) && res.secondary) ||
        (res && Array.isArray(res.secondarySessions) && res.secondarySessions) ||
        saved.secondarySessions ||
        [];
      const updatedTask = (res && res.task) || {
        ...saved,
        status: 'running',
        conversationId: primaryConvId,
        chatMode: primaryConvId ? 'existing' : saved.chatMode,
        secondarySessions: secSessions,
      };

      if (!wasNewTask && !S.tasks.some((x) => x.id === updatedTask.id)) return;
      if (AGY.app) {
        await AGY.app.loadNickCatalog();
        await AGY.app.loadTasks();
        await AGY.app.loadAgConversations(updatedTask.project);
        AGY.app.syncAllViews();
      }
      toast(boardView.formatDispatchToast(res, winPlan, updatedTask, S.lang));

      if (isStillCurrent()) {
        if (S.editRev === snapRev) {
          applySavedToCurrent(updatedTask);
          setDirty(false);
          fillDrawer();
        } else {
          S.current.status = updatedTask.status;
          S.current.conversationId = updatedTask.conversationId;
          S.current.primarySession = updatedTask.primarySession || null;
          S.current.secondarySessions = updatedTask.secondarySessions || [];
          renderDualAgNotice();
          setupChat();
        }
      }
    } catch (e) {
      if (isStillCurrent()) renderErrors([e.message || 'Lỗi khi giao việc']);
      toast(e.message || 'Lỗi khi giao việc');
    } finally {
      S.dispatching = false;
      btn.disabled = false;
      delBtn.disabled = false;
    }
  }

  async function toggleDone() {
    const S = store.state;
    if (S.saving || S.dispatching || !S.current) return;
    const reqToken = S.drawerToken;
    const origIdRef = { id: S.current.id };
    const snapRev = S.editRev;
    const snap = snapshotTaskFromDrawer();
    if (!snap) return;
    snap.status = snap.status === 'done' ? 'running' : 'done';

    S.saving = true;
    try {
      await saveSnapshot(snap, reqToken, origIdRef, snapRev);
      if (S.current && S.drawerToken === reqToken && S.current.id === origIdRef.id) {
        if (S.editRev === snapRev) fillDrawer();
      }
    } catch (e) {
      toast(e.message);
    } finally {
      S.saving = false;
    }
  }

  async function deleteCurrent() {
    const S = store.state;
    if (S.dispatching || !S.current || !S.current.id) return;
    const targetId = S.current.id;
    if (S.confirmDeleteId !== targetId) {
      S.confirmDeleteId = targetId;
      const btn = $('#d-delete');
      setBtnContent(btn, 'alert', i18n.tx(S.lang, 'Chốt xoá?', 'Chắc chắn xoá?'));
      btn.classList.add('confirming');
      clearTimeout(S.timers.deleteConfirm);
      S.timers.deleteConfirm = setTimeout(() => {
        if (S.confirmDeleteId === targetId) resetDeleteConfirm();
      }, 3000);
      return;
    }
    resetDeleteConfirm();
    const btn = $('#d-delete');
    btn.disabled = true;
    try {
      await callBridge('deleteTask', targetId);
      closeDrawer();
      if (AGY.app) await AGY.app.loadTasks();
      toast(i18n.tx(S.lang, 'Đã xoá việc.', 'Đã xoá việc'));
    } catch (e) {
      toast(e.message || 'Không xoá được việc');
    } finally {
      btn.disabled = false;
    }
  }

  function richText(text) {
    const frag = document.createDocumentFragment();
    String(text ?? '')
      .split(/(@[a-z0-9][a-z0-9_-]*)/g)
      .forEach((tok) => {
        if (!tok) return;
        frag.append(tok.startsWith('@') ? h('span', { class: 'mention' }, tok) : document.createTextNode(tok));
      });
    return frag;
  }

  async function setupChat() {
    const S = store.state;
    clearTimeout(S.timers.chat);
    S.chatPollToken += 1;
    S.lastSeq = 0;
    const t = S.current;
    if (!t) return;
    const linked = Boolean(t.conversationId);
    $('#d-chat-wrap').hidden = !linked;
    setChildren($('#d-chat'));
    $('#d-run').textContent = '';
    if (linked) pollChat();
  }

  async function pollChat() {
    const S = store.state;
    clearTimeout(S.timers.chat);
    const t = S.current;
    if (!t || !t.conversationId) return;
    const reqTaskId = t.id;
    const reqConvId = t.conversationId;
    const reqToken = S.chatPollToken;
    const reqSeq = S.lastSeq;
    const stale = () =>
      S.chatPollToken !== reqToken || !S.current || S.current.id !== reqTaskId || S.current.conversationId !== reqConvId;

    try {
      const msgs = await callBridge('swarmBoard', reqConvId, reqSeq);
      if (stale()) return;
      const box = $('#d-chat');
      if (msgs.length) {
        if (S.lastSeq === 0) setChildren(box);
        msgs.forEach((m) => {
          if (m.seq <= S.lastSeq) return;
          box.append(
            h(
              'div',
              { class: 'bubble' },
              h('div', { class: 'bubble-head' }, h('b', {}, m.agent), `#${m.seq} · ${m.time || ''}`),
              h('div', { class: 'bubble-body' }, richText(m.text))
            )
          );
          S.lastSeq = Math.max(S.lastSeq, m.seq);
        });
        box.scrollTop = box.scrollHeight;
      } else if (S.lastSeq === 0 && getBridgeFn('swarmTranscript')) {
        const tr = await callBridge('swarmTranscript', reqConvId, 12);
        if (stale()) return;
        if (Array.isArray(tr) && tr.length) {
          setChildren(
            box,
            ...tr.map((item) =>
              h(
                'div',
                { class: 'bubble' },
                h('div', { class: 'bubble-head' }, h('b', {}, item.kind === 'user' ? 'Bạn (User)' : item.kind)),
                h('div', { class: 'bubble-body' }, richText(item.text))
              )
            )
          );
          box.scrollTop = box.scrollHeight;
        } else {
          setChildren(
            box,
            h('div', { class: 'muted small' }, i18n.tx(S.lang, 'Phiên chat này chưa có tin nhắn hiển thị.', 'Chưa có tin nhắn trong phiên này.'))
          );
        }
      }
      if (S.ag.connected && getBridgeFn('agRunState')) {
        try {
          const r = await callBridge('agRunState', reqConvId);
          if (stale()) return;
          $('#d-run').textContent =
            r.runState === 'RUN_STATE_RUNNING' ? i18n.tx(S.lang, 'đang chạy trực tiếp', 'đang chạy') : i18n.tx(S.lang, 'đang chờ lệnh', 'đang chờ');
        } catch {
          if (stale()) return;
          $('#d-run').textContent = '';
        }
      }
    } catch {
      if (stale()) return;
    }
    if (stale()) return;
    S.timers.chat = setTimeout(pollChat, 3000);
  }

  function getDrawerFocusableElements(drawer) {
    const isVis = AGY.topbar && AGY.topbar.isElementVisible;
    if (!drawer || drawer.hidden) return [];
    const nodes = drawer.querySelectorAll(
      'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
    );
    return Array.from(nodes).filter((el) => (isVis ? isVis(el) : !el.hidden));
  }

  function initDrawerControls() {
    const S = store.state;
    const topbar = AGY.topbar;
    $('#d-close').addEventListener('click', () => {
      if (!confirmDiscardIfDirty()) return;
      closeDrawer();
    });
    $('#drawer-backdrop').addEventListener('click', (e) => {
      if (e.target === $('#drawer-backdrop')) {
        if (!confirmDiscardIfDirty()) return;
        closeDrawer();
      }
    });

    $('#d-title').addEventListener('input', () => setDirty(true));
    $('#d-project').addEventListener('input', () => setDirty(true));
    $('#d-goal').addEventListener('input', () => setDirty(true));
    $('#d-codex').addEventListener('change', () => setDirty(true));

    $('#d-reset-ag-dir').addEventListener('click', () => {
      if (!S.current) return;
      const dir = S.ag.conversationsDir || '';
      if (dir && $('#d-project').value !== dir) {
        $('#d-project').value = dir;
        S.current.project = dir;
        setDirty(true);
        if (AGY.app) AGY.app.loadAgConversations(dir);
      }
      toast(i18n.tx(S.lang, 'Đã trỏ về folder conversations hiện tại của Antigravity!', 'Đã đặt về thư mục conversations của Antigravity.'));
    });

    $('#d-pick').addEventListener('click', async () => {
      const p = await callBridge('chooseProject', $('#d-project').value);
      if (p && p !== $('#d-project').value) {
        $('#d-project').value = p;
        if (S.current) S.current.project = p;
        setDirty(true);
        if (AGY.app) AGY.app.loadAgConversations(p);
      }
    });

    $('#d-pick-conv-file').addEventListener('click', async () => {
      const pickFn = getBridgeFn('pickConversation');
      if (!pickFn || !S.current) return;
      const picked = await pickFn($('#d-project').value);
      if (picked && picked.conversationId) {
        $('#d-project').value = picked.project;
        S.current.project = picked.project;
        S.current.chatMode = 'existing';
        S.current.conversationId = picked.conversationId;
        setDirty(true);
        if (AGY.app) await AGY.app.loadAgConversations(picked.project);
        renderConvSelector();
        syncDispatchButtonLabel();
        setupChat();
        toast(i18n.tx(S.lang, `Đã chọn phiên chat AG (${picked.conversationId.slice(0, 8)})!`, 'Đã chọn cuộc trò chuyện Antigravity.'));
      }
    });

    $('#d-mode-new').addEventListener('click', () => setChatMode('new'));
    $('#d-mode-existing').addEventListener('click', () => setChatMode('existing'));
    $('#d-refresh-convs').addEventListener('click', async () => {
      if (AGY.app) await AGY.app.loadAgConversations(S.current ? S.current.project : undefined);
      toast(i18n.tx(S.lang, `Đã làm mới folder conversations (${S.agConvs.length} phiên chat).`, `Đã làm mới (${S.agConvs.length} phiên chat).`));
    });
    $('#d-open-ag').addEventListener('click', () => {
      topbar.launchAgAgent({}, $('#d-open-ag'), () => AGY.app && AGY.app.refreshStatus());
    });
    const dOpenIdeBtn = $('#d-open-ide');
    if (dOpenIdeBtn) {
      dOpenIdeBtn.addEventListener('click', () => {
        const pVal = $('#d-project') ? $('#d-project').value : '';
        topbar.launchAgIde(pVal, dOpenIdeBtn, () => AGY.app && AGY.app.refreshStatus());
      });
    }
    const dOpenCliBtn = $('#d-open-cli');
    if (dOpenCliBtn) {
      dOpenCliBtn.addEventListener('click', () => {
        const pVal = $('#d-project') ? $('#d-project').value : '';
        topbar.launchAgCli(pVal, dOpenCliBtn, () => AGY.app && AGY.app.refreshStatus());
      });
    }

    $('#d-link').addEventListener('change', (e) => {
      if (!S.current) return;
      const chosen = e.target.value;
      S.current.conversationId = chosen || null;
      S.current.chatMode = 'existing';
      setDirty(true);
      renderConvSelector();
      syncDispatchButtonLabel();
      setupChat();
    });

    $('#d-add-agent').addEventListener('click', () => addAgentTile());
    $('#d-save').addEventListener('click', saveDraft);
    $('#d-copy').addEventListener('click', copyPrompt);
    $('#d-copy-ag2').addEventListener('click', () => copySecondaryAgPrompt());
    $('#d-dispatch').addEventListener('click', dispatch);
    $('#d-status').addEventListener('click', toggleDone);
    $('#d-delete').addEventListener('click', deleteCurrent);
  }

  const api = {
    setDirty,
    confirmDiscardIfDirty,
    resetDeleteConfirm,
    applyDrawerSize,
    applyTileScale,
    setDrawerSizeAndMeasure,
    initDrawerResize,
    setReadyMinPct,
    buildReadyRangeControl,
    ensureAgentNickDefaults,
    blankTask,
    applySavedToCurrent,
    syncDispatchButtonLabel,
    renderConvSelector,
    renderDualAgNotice,
    syncAg2CopyButton,
    pickReadyNickForAgent,
    addAgentTile,
    updateDrawerReadyNickChips,
    renderReadyNicksQuickBar,
    renderAgents,
    renderErrors,
    fillDrawer,
    syncDrawerScalars,
    snapshotTaskFromDrawer,
    openDrawer,
    openTaskWithNick,
    closeDrawer,
    setChatMode,
    saveDraft,
    copyPrompt,
    copySecondaryAgPromptForTask,
    copySecondaryAgPrompt,
    dispatch,
    toggleDone,
    deleteCurrent,
    setupChat,
    pollChat,
    getDrawerFocusableElements,
    initDrawerControls,
  };

  AGY.taskDrawer = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
