(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});
  const store = AGY.store || (typeof require === 'function' ? require('../state/store') : {});

  const { $, h, setChildren, setBtnContent, planBadgeEl, toast, getBridgeFn, callBridge } = store;

  let closeThemePopFn = null;

  function isElementVisible(el) {
    if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
  }

  function updateConnLabel() {
    const S = store.state;
    const el = $('#conn');
    if (!el) return;
    el.textContent = S.ag.connected
      ? i18n.tx(S.lang, 'AG Trực tiếp', 'AG Daemon Trực tiếp')
      : i18n.tx(S.lang, 'AG Chế độ Copy', 'AG: Chế độ Copy');
    el.classList.toggle('ok', Boolean(S.ag.connected));
  }

  function renderTopbarState() {
    const S = store.state;
    updateConnLabel();

    const readyCount = store.readyViewsMatchingThreshold(S.readyMinPct).length;
    const tabBoard = $('#tab-board');
    if (tabBoard) {
      setChildren(
        tabBoard,
        h('span', {}, 'Việc'),
        h('span', { class: 'tab-badge' }, String(S.tasks.length))
      );
    }

    const tabOffice = $('#tab-office');
    if (tabOffice) {
      const officeUp = Boolean(S.office && S.office.running);
      const activeAgents = Number(S.office && S.office.activeAgents) || 0;
      const badgeLabel = officeUp
        ? activeAgents > 0
          ? `3D · ${activeAgents}`
          : '3D'
        : activeAgents > 0
        ? `${activeAgents} agent`
        : null;
      setChildren(
        tabOffice,
        h('span', {}, 'Văn phòng'),
        badgeLabel ? h('span', { class: `tab-badge ${officeUp ? 'ok' : ''}`.trim() }, badgeLabel) : null
      );
    }

    const tabAccounts = $('#tab-accounts');
    if (tabAccounts) {
      setChildren(
        tabAccounts,
        h('span', {}, 'Tài khoản'),
        h('span', { class: `tab-badge ${readyCount > 0 ? 'ok' : ''}`.trim() }, `${readyCount} sẵn sàng`)
      );
    }

    const activePill = $('#top-active-nick');
    if (activePill) {
      const allViews = S.nicks.map(store.cockpitNickView);
      const activeAg =
        allViews.find((v) => v.platformKey === 'antigravity' && v.isCurrent) ||
        allViews.find((v) => v.isCurrent) ||
        allViews.find((v) => v.platformKey === 'antigravity' && (v.isReady || v.cockpitReady)) ||
        allViews[0] ||
        null;

      if (activeAg) {
        const isLive = Boolean(activeAg.isCurrent || activeAg.isReady);
        activePill.classList.toggle('is-live', isLive);
        const pctCls = activeAg.readyQuotaPct < 25 ? 'low' : '';
        setChildren(
          activePill,
          h('span', { class: 'top-nick-dot', 'aria-hidden': 'true' }),
          h('span', { id: 'top-nick-email', class: 'top-nick-email' }, activeAg.primaryTitle),
          activeAg.planTier ? planBadgeEl(activeAg.planTier) : null,
          activeAg.readyState === 'ready' || activeAg.readyState === 'exhausted'
            ? h('span', { class: `top-nick-pct ${pctCls}`.trim() }, `${activeAg.readyQuotaPct}%`)
            : null
        );
        activePill.title = i18n.tx(
          S.lang,
          `Đang bật: ${activeAg.primaryTitle} (${activeAg.planTier || activeAg.platformLabel}) — bấm để đổi hoặc kích hoạt nick khác`,
          `Tài khoản đang bật: ${activeAg.primaryTitle} — bấm để quản lý hoặc chuyển tài khoản`
        );
      } else {
        activePill.classList.remove('is-live');
        setChildren(
          activePill,
          h('span', { class: 'top-nick-dot', 'aria-hidden': 'true' }),
          h('span', { id: 'top-nick-email', class: 'top-nick-email' }, i18n.tx(S.lang, 'Chọn nick Antigravity', 'Chưa có nick đang bật'))
        );
      }
    }
  }

  function syncOverlayBtn() {
    const S = store.state;
    const btn = $('#btn-overlay');
    if (!btn) return;
    const on = Boolean(S.overlay && S.overlay.enabled);
    const paused = Boolean(on && S.overlay && S.overlay.visible === false);
    btn.classList.toggle('overlay-on', on && !paused);
    setBtnContent(
      btn,
      'cursor',
      !on
        ? i18n.tx(S.lang, 'Con trỏ', 'Con trỏ')
        : paused
        ? i18n.tx(S.lang, 'Con trỏ: Ẩn', 'Con trỏ: Ẩn')
        : i18n.tx(S.lang, 'Con trỏ: Bật', 'Con trỏ: Bật')
    );
  }

  async function toggleLiveOverlay() {
    const S = store.state;
    const fn = getBridgeFn('overlayToggle');
    if (!fn) return;
    const btn = $('#btn-overlay');
    if (btn) btn.disabled = true;
    try {
      const st = await fn();
      S.overlay = st || { enabled: false, visible: false };
      syncOverlayBtn();
      toast(
        S.overlay.enabled
          ? i18n.tx(S.lang, 'Đã bật Con trỏ Agent xuyên thấu màn hình (Ctrl+Shift+O để ẩn/hiện)!', 'Đã bật lớp phủ con trỏ Agent trực tiếp (Ctrl+Shift+O để ẩn/hiện).')
          : i18n.tx(S.lang, 'Đã tắt Con trỏ Agent xuyên thấu màn hình.', 'Đã tắt lớp phủ con trỏ Agent.')
      );
    } catch (e) {
      toast(e.message || 'Không bật được Con trỏ Live');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function activeProjectDirContext() {
    const drawer = $('#drawer');
    const projInput = $('#d-project');
    if (drawer && !drawer.hidden && projInput && projInput.value) {
      return store.resolveTaskCodeDir(projInput.value);
    }
    return undefined;
  }

  async function launchAgAgent(opts = {}, btn = null, onAfter = null) {
    const S = store.state;
    if (btn) btn.disabled = true;
    try {
      const openAgentFn = getBridgeFn('openAgAgent');
      let r = null;
      if (openAgentFn) {
        r = await openAgentFn(opts || {});
      } else if (getBridgeFn('surfaceLogin')) {
        r = await callBridge('surfaceLogin', 'antigravity', 'agent', opts || {});
      } else if (getBridgeFn('openAntigravity')) {
        r = await callBridge('openAntigravity');
      } else {
        throw new Error('Chưa sẵn sàng kênh mở AG Agent gốc.');
      }
      toast((r && r.hint) || i18n.tx(S.lang, 'Đã mở & đưa AG Agent gốc lên tiền cảnh!', 'Đã mở AG Agent gốc.'));
      if (typeof onAfter === 'function') setTimeout(onAfter, 2500);
    } catch (e) {
      toast(e.message || 'Không mở được AG Agent gốc');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function launchAgIde(rawProjectDir = '', btn = null, onAfter = null) {
    const S = store.state;
    if (btn) btn.disabled = true;
    const projectDir = store.resolveTaskCodeDir(rawProjectDir);
    try {
      const openIdeFn = getBridgeFn('openAgIde');
      const r = openIdeFn
        ? await openIdeFn(projectDir)
        : await callBridge('surfaceLogin', 'antigravity', 'ide', projectDir ? { projectDir } : {});
      toast(
        (r && r.hint) ||
          (projectDir
            ? i18n.tx(S.lang, 'Đã mở AG IDE tại thư mục dự án đã chọn!', 'Đã mở AG IDE với thư mục dự án.')
            : i18n.tx(S.lang, 'Đã mở & đưa AG IDE lên tiền cảnh!', 'Đã mở AG IDE.'))
      );
      if (typeof onAfter === 'function') setTimeout(onAfter, 2500);
    } catch (e) {
      toast(e.message || 'Không mở được AG IDE');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function launchAgCli(rawProjectDir = '', btn = null, onAfter = null) {
    const S = store.state;
    if (btn) btn.disabled = true;
    const projectDir = store.resolveTaskCodeDir(rawProjectDir);
    try {
      const openCliFn = getBridgeFn('openAgCli');
      const r = openCliFn
        ? await openCliFn(projectDir)
        : await callBridge('surfaceLogin', 'antigravity', 'cli', projectDir ? { projectDir } : {});
      toast(
        (r && r.hint) ||
          (projectDir
            ? i18n.tx(S.lang, 'Đã mở cửa sổ AG CLI (agy) tại thư mục dự án!', 'Đã mở cửa sổ AG CLI tại thư mục dự án.')
            : i18n.tx(S.lang, 'Đã mở cửa sổ AG CLI (agy) thực thi độc lập!', 'Đã mở cửa sổ AG CLI.'))
      );
      if (typeof onAfter === 'function') setTimeout(onAfter, 2500);
    } catch (e) {
      toast(e.message || 'Không mở được AG CLI');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function applyTheme(mode, accent) {
    const m = i18n.THEME_MODES.some(([k]) => k === mode) ? mode : 'midnight';
    const a = i18n.THEME_ACCENTS.some(([k]) => k === accent) ? accent : 'blue';
    document.documentElement.dataset.mode = m;
    document.documentElement.dataset.accent = a;
    try {
      localStorage.setItem('agy_theme_mode', m);
      localStorage.setItem('agy_theme_accent', a);
    } catch {
      // ignore
    }
    document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
    document.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('active', b.dataset.accent === a));
  }

  function initThemePicker({ onOfficeSync } = {}) {
    const S = store.state;
    let mode = 'midnight';
    let accent = 'blue';
    try {
      mode = localStorage.getItem('agy_theme_mode') || mode;
      accent = localStorage.getItem('agy_theme_accent') || accent;
    } catch {
      // ignore
    }
    setChildren(
      $('#theme-modes'),
      ...i18n.THEME_MODES.map(([k, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: `mode-btn mb-${k}`,
            'data-mode': k,
            onclick: () => applyTheme(k, document.documentElement.dataset.accent),
          },
          label
        )
      )
    );
    setChildren(
      $('#theme-accents'),
      ...i18n.THEME_ACCENTS.map(([k, label]) =>
        h('button', {
          type: 'button',
          class: `swatch sw-${k}`,
          'data-accent': k,
          title: label,
          onclick: () => applyTheme(document.documentElement.dataset.mode, k),
        })
      )
    );
    applyTheme(mode, accent);
    const pop = $('#theme-pop');
    const setPop = (open) => {
      if (!pop) return;
      pop.hidden = !open;
      if (S.view === 'office') {
        const hideFn = getBridgeFn('officeHide');
        if (open && hideFn) hideFn();
        else if (S.office && S.office.running && $('#drawer-backdrop').hidden && typeof onOfficeSync === 'function') {
          onOfficeSync();
        }
      }
    };
    closeThemePopFn = () => {
      if (pop && !pop.hidden) {
        setPop(false);
        const themeBtn = $('#btn-theme');
        if (isElementVisible(themeBtn)) themeBtn.focus({ preventScroll: true });
      }
    };
    const btnTheme = $('#btn-theme');
    if (btnTheme && pop) {
      btnTheme.addEventListener('click', (e) => {
        e.stopPropagation();
        setPop(pop.hidden);
      });
      pop.addEventListener('click', (e) => e.stopPropagation());
    }
    document.addEventListener('click', () => {
      if (pop && !pop.hidden) setPop(false);
    });
  }

  function closeThemePop() {
    if (typeof closeThemePopFn === 'function') closeThemePopFn();
  }

  const api = {
    isElementVisible,
    updateConnLabel,
    renderTopbarState,
    syncOverlayBtn,
    toggleLiveOverlay,
    activeProjectDirContext,
    launchAgAgent,
    launchAgIde,
    launchAgCli,
    applyTheme,
    initThemePicker,
    closeThemePop,
  };

  AGY.topbar = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
