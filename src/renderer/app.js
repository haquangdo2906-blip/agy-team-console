'use strict';

(function (root) {
  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n;
  const store = AGY.store;
  const topbar = AGY.topbar;
  const boardView = AGY.boardView;
  const taskDrawer = AGY.taskDrawer;
  const accountsView = AGY.accountsView;
  const officeView = AGY.officeView;

  const { $, toast, getBridgeFn, callBridge } = store;
  const S = store.state;
  let inflightRefresh = null;
  let pendingForceRefresh = false;
  let refreshReqSeq = 0;
  let latestAppliedRefreshSeq = 0;
  let lastRefreshAt = 0;
  let pendingHiddenCatalogSync = false;
  let tasksNeedsRecovery = false;
  let isBootingTasks = true;
  const bootProgressQueue = [];

  function isProgressEventNewerThanTask(evtPayload, task) {
    if (!evtPayload || !task) return true;
    const evVer = Number.isFinite(Number(evtPayload.runVersion)) ? Number(evtPayload.runVersion) : null;
    const tVer = Number.isFinite(Number(task.runVersion)) ? Number(task.runVersion) : null;
    if (evVer !== null && tVer !== null && evVer !== tVer) {
      return evVer > tVer;
    }
    const evMs = evtPayload.updatedAt ? Date.parse(evtPayload.updatedAt) : NaN;
    const tMs = task.updatedAt ? Date.parse(task.updatedAt) : NaN;
    if (Number.isFinite(evMs) && Number.isFinite(tMs) && evMs < tMs) {
      return false;
    }
    return true;
  }

  function flushBootTaskProgress() {
    isBootingTasks = false;
    while (bootProgressQueue.length > 0) {
      const evtPayload = bootProgressQueue.shift();
      if (!evtPayload || !evtPayload.taskId) continue;
      const target = (S.tasks || []).find((t) => t && t.id === evtPayload.taskId);
      if (target && !isProgressEventNewerThanTask(evtPayload, target)) continue;
      store.applyTaskProgressPayload(evtPayload);
    }
  }

  function view(name) {
    S.view = name;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
    if (name !== 'board') taskDrawer.closeDrawer();
    if (name === 'accounts') accountsView.renderAccounts();
    if (name === 'office') {
      officeView.enterOffice();
    } else {
      officeView.stopOfficePoll();
      const hideFn = getBridgeFn('officeHide');
      if (hideFn) hideFn();
    }
  }

  function syncAllViews() {
    topbar.renderTopbarState();
    boardView.renderBoard();
    if (S.view === 'accounts') {
      accountsView.renderCockpitOverview();
      accountsView.renderDualAccountsSection();
    }
    if (S.current && !$('#drawer').hidden) {
      $('#d-avail').textContent = store.availSummaryText();
      taskDrawer.syncDispatchButtonLabel();
      taskDrawer.renderConvSelector();
      const agentsBox = $('#d-agents');
      const active = document.activeElement;
      const isTypingInAgent =
        Boolean(agentsBox && active && agentsBox.contains(active)) &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT');
      if (!isTypingInAgent) {
        if (!S.dirty) taskDrawer.ensureAgentNickDefaults(S.current);
        taskDrawer.renderAgents();
      } else {
        taskDrawer.renderReadyNicksQuickBar();
        taskDrawer.renderDualAgNotice();
      }
      taskDrawer.syncAg2CopyButton();
    }
  }

  function applyLangUI() {
    i18n.applyStaticLangTexts({
      $,
      setBtnContent: store.setBtnContent,
      lang: S.lang,
    });
    topbar.syncOverlayBtn();
    officeView.syncOfficeLowLagBtn();
    if (S.office) officeView.syncOfficeMouseBtn();
    accountsView.setNickFormMode(S.nickMode);
    syncAllViews();
    if (S.view === 'accounts') accountsView.renderAccounts();
    if (S.current) taskDrawer.fillDrawer();
  }

  function setLang(mode) {
    S.lang = mode === 'std' ? 'std' : 'genz';
    try {
      localStorage.setItem('agy_lang_vibe', S.lang);
    } catch {
      // ignore
    }
    applyLangUI();
  }

  async function loadNickCatalog() {
    const fn = getBridgeFn('nickCatalog');
    if (!fn) return;
    try {
      const cat = await fn();
      if (cat && Array.isArray(cat.nicks)) {
        store.applyNickCatalog(cat);
      }
    } catch {
      // ignore
    }
  }

  async function loadAgConversations(customDir) {
    const fn = getBridgeFn('agConversations');
    if (!fn) return;
    try {
      const res = await fn(customDir || undefined);
      if (res && typeof res === 'object') {
        if (res.defaultConversationsDir && !S.ag.conversationsDir) {
          S.ag.conversationsDir = res.defaultConversationsDir;
        }
        S.agConvs = Array.isArray(res.items) ? res.items : [];
        if (S.current) taskDrawer.renderConvSelector();
        boardView.renderBoard();
      }
    } catch {
      // ignore
    }
  }

  async function loadTasks() {
    const list = await callBridge('listTasks');
    tasksNeedsRecovery = false;
    S.tasks = Array.isArray(list) ? list : [];
    flushBootTaskProgress();
    if (S.current && S.current.id && !S.dirty) {
      const match = S.tasks.find((t) => t.id === S.current.id);
      if (match) {
        S.current.status = match.status || S.current.status;
        S.current.secondarySessions = Array.isArray(match.secondarySessions) ? match.secondarySessions : S.current.secondarySessions;
        S.current.agentStates = match.agentStates || S.current.agentStates;
      }
    }
    topbar.renderTopbarState();
    boardView.renderBoard();
  }

  function applySnapshotPayload(snap, seq = null) {
    if (!snap || typeof snap !== 'object') return;
    const allowEnvUpdate = seq === null || seq >= latestAppliedRefreshSeq;
    if (allowEnvUpdate) {
      if (seq !== null) latestAppliedRefreshSeq = seq;
      if (snap.status && typeof snap.status === 'object') S.status = snap.status;
      if (snap.agInfo && typeof snap.agInfo === 'object') S.ag = snap.agInfo;
      if (snap.models && typeof snap.models === 'object') {
        const m = snap.models;
        S.models = Array.isArray(m.models) ? m.models.filter((x) => !store.isLegacyRemovedModel(x)) : [];
        S.available = Array.isArray(m.available) ? m.available.filter((x) => !store.isLegacyRemovedModel(x)) : [];
        S.capturedAt = m.capturedAt || S.capturedAt;
      }
      if (snap.nickCatalog && Array.isArray(snap.nickCatalog.nicks)) {
        store.applyNickCatalog(snap.nickCatalog);
      }
    }
    if (Array.isArray(snap.tasks)) {
      tasksNeedsRecovery = false;
      S.tasks = snap.tasks;
      flushBootTaskProgress();
      if (S.current && S.current.id && !S.dirty) {
        const match = S.tasks.find((t) => t.id === S.current.id);
        if (match) {
          S.current.status = match.status || S.current.status;
          S.current.secondarySessions = Array.isArray(match.secondarySessions) ? match.secondarySessions : S.current.secondarySessions;
          S.current.agentStates = match.agentStates || S.current.agentStates;
        }
      }
    }
    if (snap.conversations && typeof snap.conversations === 'object') {
      if (snap.conversations.defaultConversationsDir && !S.ag.conversationsDir) {
        S.ag.conversationsDir = snap.conversations.defaultConversationsDir;
      }
      S.agConvs = Array.isArray(snap.conversations.items) ? snap.conversations.items : [];
    }
  }

  async function refreshStatus(opts = {}) {
    const force = Boolean(opts && opts.force);
    if (inflightRefresh) {
      if (force) pendingForceRefresh = true;
      return inflightRefresh;
    }
    const seq = ++refreshReqSeq;
    const runPromise = (async () => {
      try {
        const snapFn = getBridgeFn('appSnapshot');
        if (snapFn) {
          const snap = await snapFn({ force });
          if (seq >= latestAppliedRefreshSeq) {
            latestAppliedRefreshSeq = seq;
            applySnapshotPayload(snap);
            lastRefreshAt = Date.now();
          }
        } else {
          const agFn = getBridgeFn('agInfo');
          const [st, agInfo] = await Promise.all([
            callBridge('statusAll'),
            agFn ? agFn().catch(() => null) : Promise.resolve(null),
          ]);
          const m = await callBridge('loadModels', { byom: st ? st.byomAccounts : undefined });
          if (seq >= latestAppliedRefreshSeq) {
            latestAppliedRefreshSeq = seq;
            S.status = st;
            if (agInfo && typeof agInfo === 'object') {
              S.ag = agInfo;
            }
            S.models = Array.isArray(m && m.models) ? m.models.filter((x) => !store.isLegacyRemovedModel(x)) : [];
            S.available = Array.isArray(m && m.available) ? m.available.filter((x) => !store.isLegacyRemovedModel(x)) : [];
            S.capturedAt = (m && m.capturedAt) || S.capturedAt;
            await loadNickCatalog();
            lastRefreshAt = Date.now();
          }
        }
        syncAllViews();
        if (S.view === 'accounts') {
          await accountsView.renderAccounts();
        }
      } catch {
        // ignore transient status errors
      } finally {
        if (inflightRefresh === runPromise) inflightRefresh = null;
        if (pendingForceRefresh) {
          pendingForceRefresh = false;
          await refreshStatus({ force: true });
        }
      }
    })();
    inflightRefresh = runPromise;
    return runPromise;
  }

  function bindGlobalKeyboard() {
    document.addEventListener('keydown', (e) => {
      const themePop = $('#theme-pop');
      const drawer = $('#drawer');
      if (e.key === 'Escape') {
        if (themePop && !themePop.hidden) {
          e.preventDefault();
          return topbar.closeThemePop();
        }
        if (drawer && !drawer.hidden) {
          e.preventDefault();
          if (taskDrawer.confirmDiscardIfDirty()) taskDrawer.closeDrawer();
        }
        return;
      }
      if (e.key === 'Tab' && drawer && !drawer.hidden) {
        const focusables = taskDrawer.getDrawerFocusableElements(drawer);
        if (!focusables.length) return e.preventDefault();
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || !drawer.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !drawer.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    });
  }

  function bindTopbarAndWindowControls() {
    document.querySelectorAll('.tab-btn').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.dataset.view !== S.view && !$('#drawer-backdrop').hidden && !taskDrawer.confirmDiscardIfDirty()) return;
        view(b.dataset.view);
      })
    );
    const topActiveNickBtn = $('#top-active-nick');
    if (topActiveNickBtn) {
      topActiveNickBtn.addEventListener('click', () => {
        if (!$('#drawer-backdrop').hidden && !taskDrawer.confirmDiscardIfDirty()) return;
        view('accounts');
        const currentCard = document.querySelector('.ck-card.is-current') || $('#ck-ready-banner');
        if (currentCard) currentCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
    const topAgAgentBtn = $('#top-open-ag-agent');
    if (topAgAgentBtn) topAgAgentBtn.addEventListener('click', () => topbar.launchAgAgent({}, topAgAgentBtn, refreshStatus));
    const topAgIdeBtn = $('#top-open-ag-ide');
    if (topAgIdeBtn) topAgIdeBtn.addEventListener('click', () => topbar.launchAgIde(topbar.activeProjectDirContext() || '', topAgIdeBtn, refreshStatus));
    const topAgCliBtn = $('#top-open-ag-cli');
    if (topAgCliBtn) topAgCliBtn.addEventListener('click', () => topbar.launchAgCli(topbar.activeProjectDirContext() || '', topAgCliBtn, refreshStatus));

    $('#btn-lang').addEventListener('click', () => {
      setLang(S.lang === 'genz' ? 'std' : 'genz');
      toast(S.lang === 'genz' ? 'Đã bật bản Việt hoá phong cách GenZ!' : 'Đã chuyển về câu chữ tiêu chuẩn.');
    });
    $('#btn-new').addEventListener('click', () => {
      if (!taskDrawer.confirmDiscardIfDirty()) return;
      const hideFn = getBridgeFn('officeHide');
      if (hideFn) hideFn();
      view('board');
      taskDrawer.openDrawer(null);
    });
    if ($('#btn-overlay')) $('#btn-overlay').addEventListener('click', topbar.toggleLiveOverlay);
    const onOverlayFn = getBridgeFn('onOverlayChanged');
    if (onOverlayFn) {
      onOverlayFn((st) => {
        S.overlay = st || { enabled: false, visible: false };
        topbar.syncOverlayBtn();
      });
    }
    const overlayStatusFn = getBridgeFn('overlayStatus');
    if (overlayStatusFn) {
      overlayStatusFn().then((st) => {
        S.overlay = st || { enabled: false, visible: false };
        topbar.syncOverlayBtn();
      }).catch(() => {});
    }
    window.addEventListener('resize', () => {
      if (!$('#drawer-backdrop').hidden) taskDrawer.applyDrawerSize(S.drawerSize.width, S.drawerSize.height, { preset: S.drawerSize.preset, save: false });
      if (S.view === 'office' && S.office && S.office.running && $('#drawer-backdrop').hidden && $('#theme-pop').hidden) officeView.placeOffice();
    });
  }

  const isHiddenDoc = () => typeof document !== 'undefined' && document.hidden === true;

  function bindRealtimeStateEvents() {
    store.bindStateEvents({
      onCatalogRefresh: () => {
        if (isHiddenDoc()) {
          pendingHiddenCatalogSync = true;
          return;
        }
        pendingHiddenCatalogSync = false;
        refreshStatus({ force: true });
      },
      onAccountSwitched: (payload) => {
        const who = payload && (payload.email || payload.switchedTo || payload.accountId);
        if (who) toast(`Cockpit Tools đã chuyển sang "${who}".`);
      },
      onTaskProgress: (payload) => {
        if (isBootingTasks && payload) bootProgressQueue.push(payload);
        syncAllViews();
      },
      onOfficeAgents: (payload) => {
        if (!payload || typeof payload !== 'object') return;
        S.office = {
          ...(S.office || {}),
          activeAgents: Number(payload.activeCount) || 0,
          bridgedTotal: Number(payload.totalCount) || 0,
        };
        topbar.renderTopbarState();
        if (S.view === 'office' && typeof officeView.updateOfficeStateBadge === 'function') {
          officeView.updateOfficeStateBadge();
        }
      },
      onError: (payload) => {
        if (payload && payload.message) toast(payload.message);
      },
    });
  }

  async function init() {
    try {
      const savedLang = localStorage.getItem('agy_lang_vibe');
      if (savedLang === 'std' || savedLang === 'genz') S.lang = savedLang;
      const savedLowLag = localStorage.getItem('agy_office_lowlag');
      if (savedLowLag === '0') S.officeLowLag = false;
    } catch {
      // ignore
    }

    bindTopbarAndWindowControls();
    bindGlobalKeyboard();
    topbar.initThemePicker({ onOfficeSync: () => officeView.placeOffice() });
    taskDrawer.initDrawerResize();
    taskDrawer.initDrawerControls();
    boardView.initBoardControls();
    accountsView.initCockpitToolbar();
    accountsView.initNickForm();
    officeView.initOfficeControls();
    bindRealtimeStateEvents();

    applyLangUI();
    view('board');

    const snapFn = getBridgeFn('appSnapshot');
    if (snapFn) {
      const bootSeq = ++refreshReqSeq;
      let snap = null;
      try {
        snap = await snapFn({ includeTasks: true, includeConversations: true });
      } catch {
        snap = null;
      }
      if (snap && typeof snap === 'object') {
        applySnapshotPayload(snap, bootSeq);
        if ((snap.status || snap.nickCatalog || snap.models) && bootSeq >= latestAppliedRefreshSeq) {
          lastRefreshAt = Date.now();
        }
      }
      const recoveries = [];
      if (!snap || !snap.status || !snap.agInfo || !snap.models || !snap.nickCatalog) {
        recoveries.push(refreshStatus({ force: true }).catch(() => {}));
      }
      if (!snap || !Array.isArray(snap.tasks)) {
        tasksNeedsRecovery = true;
        recoveries.push(loadTasks().catch(() => {}));
      }
      if (!snap || !snap.conversations) {
        recoveries.push(loadAgConversations(S.ag.conversationsDir).catch(() => {}));
      }
      if (recoveries.length) {
        await Promise.allSettled(recoveries);
      }
      syncAllViews();
    } else {
      const agInfoFn = getBridgeFn('agInfo');
      if (agInfoFn) {
        S.ag = (await agInfoFn().catch(() => S.ag)) || S.ag;
      }
      topbar.updateConnLabel();
      await Promise.allSettled([
        loadTasks().catch(() => { tasksNeedsRecovery = true; }),
        loadAgConversations(S.ag.conversationsDir).catch(() => {}),
        refreshStatus().catch(() => {}),
      ]);
    }
    root.__agyInitReady = true;
    if (typeof globalThis !== 'undefined') globalThis.__agyInitReady = true;

    const officeStatusFn = getBridgeFn('officeStatus');
    if (officeStatusFn) {
      officeStatusFn()
        .then((st) => {
          if (st && typeof st === 'object') {
            S.office = st;
            topbar.renderTopbarState();
          }
        })
        .catch(() => {});
    }

    const shouldApplyLiveModels = (liveRes, prevCapturedAt, prevCount) => {
      if (!liveRes || typeof liveRes !== 'object') return false;
      if (liveRes.updated === true) return true;
      if (liveRes.capturedAt && prevCapturedAt && liveRes.capturedAt !== prevCapturedAt) return true;
      if (typeof liveRes.count === 'number' && liveRes.count !== prevCount) return true;
      return false;
    };

    try {
      const prevCapturedAt = S.capturedAt;
      const prevCount = S.models.length;
      const liveRes = await callBridge('refreshModelsLive');
      if (shouldApplyLiveModels(liveRes, prevCapturedAt, prevCount)) {
        await refreshStatus({ force: true });
      }
    } catch {
      // keep cached models snapshot
    }

    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (isHiddenDoc()) return;
        if (tasksNeedsRecovery) {
          loadTasks().catch(() => {});
        }
        if (pendingHiddenCatalogSync) {
          pendingHiddenCatalogSync = false;
          if (typeof store.cancelCatalogRefreshDebounce === 'function') store.cancelCatalogRefreshDebounce();
          refreshStatus({ force: true });
        } else if (Date.now() - lastRefreshAt > 45000) {
          refreshStatus();
        }
      });
    }
    setInterval(() => {
      if (isHiddenDoc()) return;
      if (tasksNeedsRecovery) loadTasks().catch(() => {});
      refreshStatus();
    }, 120000);
    setInterval(() => {
      if (isHiddenDoc()) return;
      const prevCapturedAt = S.capturedAt;
      const prevCount = S.models.length;
      callBridge('refreshModelsLive')
        .then((res) => {
          if (shouldApplyLiveModels(res, prevCapturedAt, prevCount)) return refreshStatus({ force: true });
          return null;
        })
        .catch(() => {});
    }, 300000);
  }

  AGY.app = {
    view,
    syncAllViews,
    applyLangUI,
    setLang,
    loadNickCatalog,
    loadAgConversations,
    loadTasks,
    refreshStatus,
    init,
  };

  root.__ui = {
    view,
    setTheme: topbar.applyTheme,
    setLang,
    openThemePicker: (open = true) => {
      $('#theme-pop').hidden = !open;
    },
    openFirstTask: () => {
      const t = S.tasks.find((x) => x.conversationId) || S.tasks[0];
      if (t) taskDrawer.openDrawer(t.id);
      else taskDrawer.openDrawer(null);
    },
    openNewTaskWithNick: (nickId) => taskDrawer.openTaskWithNick(nickId),
    setDrawerSize: (w, hPx) => taskDrawer.setDrawerSizeAndMeasure(w, hPx),
    copyCurrentPrompt: () => taskDrawer.copyPrompt(),
  };

  root.__agySelftest = {
    version: '1.1.1',
    getState: () => S,
    getModules: () => Object.keys(AGY),
    setDrawerSize: (w, hPx) => taskDrawer.setDrawerSizeAndMeasure(w, hPx),
    planTaskAgWindows: store.planTaskAgWindows,
    renderAccounts: accountsView.renderAccounts,
    openDrawer: taskDrawer.openDrawer,
    copySecondaryAgPrompt: taskDrawer.copySecondaryAgPrompt,
  };

  // Compatibility bindings for unit tests and legacy callers
  root.S = S;
  root.renderAccounts = accountsView.renderAccounts;
  root.planTaskAgWindows = store.planTaskAgWindows;
  root.openDrawer = taskDrawer.openDrawer;
  root.copySecondaryAgPrompt = taskDrawer.copySecondaryAgPrompt;
  if (typeof globalThis !== 'undefined' && globalThis !== root) {
    Object.assign(globalThis, {
      AGY,
      S,
      renderAccounts: accountsView.renderAccounts,
      planTaskAgWindows: store.planTaskAgWindows,
      openDrawer: taskDrawer.openDrawer,
      copySecondaryAgPrompt: taskDrawer.copySecondaryAgPrompt,
      __ui: root.__ui,
      __agySelftest: root.__agySelftest,
    });
  }

  init();
})(typeof window !== 'undefined' ? window : globalThis);
