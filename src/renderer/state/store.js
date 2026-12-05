(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICON_SHAPES = {
    plus: [['path', { d: 'M8 3.2V12.8M3.2 8H12.8' }]],
    play: [['path', { d: 'M4.6 3.2L12.8 8L4.6 12.8V3.2Z' }]],
    refresh: [
      ['path', { d: 'M13.2 8A5.2 5.2 0 1 1 11.7 4.3' }],
      ['path', { d: 'M13.2 2.8V5.6H10.4' }],
    ],
    copy: [
      ['rect', { x: '5.5', y: '5.5', width: '7.5', height: '7.5', rx: '1.5' }],
      ['path', { d: 'M10.5 5.5V3.8C10.5 3.36 10.14 3 9.7 3H3.8C3.36 3 3 3.36 3 3.8V9.7C3 10.14 3.36 10.5 3.8 10.5H5.5' }],
    ],
    trash: [
      ['path', { d: 'M2.8 4.5H13.2' }],
      ['path', { d: 'M6.2 4.5V3.2C6.2 2.87 6.47 2.6 6.8 2.6H9.2C9.53 2.6 9.8 2.87 9.8 3.2V4.5' }],
      ['path', { d: 'M4.2 4.5L4.8 12.6C4.84 13.16 5.3 13.6 5.86 13.6H10.14C10.7 13.6 11.16 13.16 11.2 12.6L11.8 4.5' }],
      ['path', { d: 'M6.8 7.2V11M9.2 7.2V11' }],
    ],
    close: [['path', { d: 'M4 4L12 12M12 4L4 12' }]],
    search: [
      ['circle', { cx: '7.2', cy: '7.2', r: '4.2' }],
      ['path', { d: 'M10.3 10.3L13.2 13.2' }],
    ],
    sliders: [
      ['path', { d: 'M2.5 4.5H5.2M8 4.5H13.5M2.5 8H9.2M12 8H13.5M2.5 11.5H4.2M7 11.5H13.5' }],
      ['circle', { cx: '6.6', cy: '4.5', r: '1.4' }],
      ['circle', { cx: '10.6', cy: '8', r: '1.4' }],
      ['circle', { cx: '5.6', cy: '11.5', r: '1.4' }],
    ],
    cursor: [
      ['path', { d: 'M3.4 2.6L12.6 7.1L8.3 8.5L6.8 12.8L3.4 2.6Z' }],
      ['path', { d: 'M8.5 8.7L12.4 12.6' }],
    ],
    external: [
      ['path', { d: 'M9.5 2.8H13.2V6.5M13 3L7.5 8.5' }],
      ['path', { d: 'M6.8 4H4.2C3.54 4 3 4.54 3 5.2V11.8C3 12.46 3.54 13 4.2 13H10.8C11.46 13 12 12.46 12 11.8V9.2' }],
    ],
    folder: [
      ['path', { d: 'M2.4 4.6C2.4 3.94 2.94 3.4 3.6 3.4H6.3L7.7 5H12.4C13.06 5 13.6 5.54 13.6 6.2V11.6C13.6 12.26 13.06 12.8 12.4 12.8H3.6C2.94 12.8 2.4 12.26 2.4 11.6V4.6Z' }],
    ],
    chat: [
      ['path', { d: 'M3 3.8C3 3.14 3.54 2.6 4.2 2.6H11.8C12.46 2.6 13 3.14 13 3.8V9.6C13 10.26 12.46 10.8 11.8 10.8H6.6L3.6 13.2V10.8H4.2C3.54 10.8 3 10.26 3 9.6V3.8Z' }],
    ],
    check: [['path', { d: 'M3.2 8.4L6.4 11.6L12.8 4.6' }]],
    alert: [
      ['path', { d: 'M8 2.6L13.8 12.8H2.2L8 2.6Z' }],
      ['path', { d: 'M8 6.4V9.2M8 11.1H8.01' }],
    ],
    bolt: [['path', { d: 'M8.8 2.2L3.8 8.8H8L7.2 13.8L12.2 7.2H8L8.8 2.2Z' }]],
    code: [
      ['path', { d: 'M5.4 4.6L2.2 8L5.4 11.4' }],
      ['path', { d: 'M10.6 4.6L13.8 8L10.6 11.4' }],
      ['path', { d: 'M9.1 3.2L6.9 12.8' }],
    ],
    terminal: [
      ['rect', { x: '2.2', y: '3', width: '11.6', height: '10', rx: '1.8' }],
      ['path', { d: 'M4.8 6.2L7.2 8L4.8 9.8' }],
      ['path', { d: 'M8.4 10H11.2' }],
    ],
    window: [
      ['rect', { x: '2.4', y: '3.2', width: '9.2', height: '7.6', rx: '1.4' }],
      ['path', { d: 'M6.4 10.8V12.2C6.4 12.75 6.85 13.2 7.4 13.2H12.6C13.15 13.2 13.6 12.75 13.6 12.2V6.6C13.6 6.05 13.15 5.6 12.6 5.6H11.6' }],
    ],
    columns: [
      ['rect', { x: '2.4', y: '3', width: '3.2', height: '10', rx: '0.8' }],
      ['rect', { x: '6.4', y: '3', width: '3.2', height: '10', rx: '0.8' }],
      ['rect', { x: '10.4', y: '3', width: '3.2', height: '10', rx: '0.8' }],
    ],
    grid: [
      ['rect', { x: '2.6', y: '2.8', width: '4.6', height: '4.6', rx: '1' }],
      ['rect', { x: '8.8', y: '2.8', width: '4.6', height: '4.6', rx: '1' }],
      ['rect', { x: '2.6', y: '8.6', width: '4.6', height: '4.6', rx: '1' }],
      ['rect', { x: '8.8', y: '8.6', width: '4.6', height: '4.6', rx: '1' }],
    ],
    list: [['path', { d: 'M3 4.5H13M3 8H13M3 11.5H13' }]],
    palette: [
      ['path', { d: 'M8 2.4a5.6 5.6 0 1 0 0 11.2c.83 0 1.4-.57 1.4-1.32 0-.35-.13-.66-.35-.9-.21-.24-.33-.53-.33-.86 0-.73.6-1.32 1.35-1.32h1.53A2.4 2.4 0 0 0 14 6.8C14 4.37 11.31 2.4 8 2.4Z' }],
      ['circle', { cx: '5.6', cy: '6.6', r: '0.75', fill: 'currentColor', stroke: 'none' }],
      ['circle', { cx: '8', cy: '5.2', r: '0.75', fill: 'currentColor', stroke: 'none' }],
      ['circle', { cx: '10.4', cy: '6.6', r: '0.75', fill: 'currentColor', stroke: 'none' }],
    ],
  };

  /* ---------- Bridge Accessors ---------- */
  function getBridgeFn(name) {
    if (typeof window !== 'undefined') {
      if (window.team && typeof window.team[name] === 'function') return window.team[name].bind(window.team);
      if (window.agy && typeof window.agy[name] === 'function') return window.agy[name].bind(window.agy);
      if (window.api && typeof window.api[name] === 'function') return window.api[name].bind(window.api);
    }
    if (typeof root.api !== 'undefined' && root.api && typeof root.api[name] === 'function') {
      return root.api[name].bind(root.api);
    }
    return null;
  }

  async function callBridge(name, ...args) {
    const fn = getBridgeFn(name);
    if (!fn) throw new Error(`Kênh IPC "${name}" chưa sẵn sàng.`);
    return fn(...args);
  }

  /* ---------- Reactive Unidirectional State Store ---------- */
  const state = {
    view: 'board',
    lang: 'genz',
    tasks: [],
    models: [],
    available: [],
    nicks: [],
    availableNickModels: [],
    capturedAt: null,
    status: null,
    ag: { connected: false, conversationsDir: '' },
    agConvs: [],
    office: null,
    officeLowLag: true,
    current: null,
    drawerToken: 0,
    editRev: 0,
    dirty: false,
    dispatching: false,
    saving: false,
    confirmDeleteId: null,
    confirmDeleteNickId: null,
    nickMode: 'ag-profile',
    agSlot2Mode: 'ag-profile',
    acctSearch: '',
    acctPlatform: 'all',
    acctStateFilter: 'all',
    acctSort: 'quota',
    readyMinPct: 5,
    boardStage: 'all',
    boardLayout: 'columns',
    boardSearch: '',
    drawerSize: { width: 840, height: 680, preset: 'medium' },
    tileScale: 240,
    autoLaunchSecondary: true,
    overlay: { enabled: false, visible: false },
    lastSeq: 0,
    chatPollToken: 0,
    timers: {},
  };

  const listeners = new Set();

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function notify(meta = {}) {
    for (const fn of [...listeners]) {
      try {
        fn(state, meta);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  function setState(patchOrUpdater, meta = {}) {
    const patch = typeof patchOrUpdater === 'function' ? patchOrUpdater(state) : patchOrUpdater;
    if (patch && typeof patch === 'object') {
      Object.assign(state, patch);
    }
    notify(meta);
    return state;
  }

  function dispatch(action) {
    if (!action || typeof action !== 'object') return state;
    switch (action.type) {
      case 'SET_VIEW':
        return setState({ view: action.view || 'board' }, { type: action.type });
      case 'SET_LANG':
        return setState({ lang: action.lang === 'std' ? 'std' : 'genz' }, { type: action.type });
      case 'SET_TASKS':
        return setState({ tasks: Array.isArray(action.tasks) ? action.tasks : [] }, { type: action.type });
      case 'SET_STATUS':
        return setState({ status: action.status || null }, { type: action.type });
      case 'SET_MODELS':
        return setState(
          {
            models: Array.isArray(action.models) ? action.models : [],
            available: Array.isArray(action.available) ? action.available : [],
            capturedAt: action.capturedAt || state.capturedAt,
          },
          { type: action.type }
        );
      case 'SET_READY_MIN_PCT':
        return setState({ readyMinPct: action.readyMinPct }, { type: action.type });
      case 'SET_AUTO_LAUNCH_SECONDARY':
        return setState({ autoLaunchSecondary: Boolean(action.enabled) }, { type: action.type });
      case 'TASK_PROGRESS':
        applyTaskProgressPayload(action.payload);
        notify({ type: action.type, payload: action.payload });
        return state;
      default:
        notify({ type: action.type || 'CUSTOM', action });
        return state;
    }
  }

  /* ---------- Dynamic CSSStyleSheet Rule Manager (CSP-safe, Zero inline style=) ---------- */
  const dynamicRuleMap = new Map();
  let dynamicSheet = null;

  function ensureDynamicSheet() {
    if (dynamicSheet) return dynamicSheet;
    if (typeof document === 'undefined' || typeof CSSStyleSheet !== 'function') return null;
    try {
      const sheet = new CSSStyleSheet();
      if (Array.isArray(document.adoptedStyleSheets)) {
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        dynamicSheet = sheet;
        return dynamicSheet;
      }
    } catch {
      // Fall back safely in synthetic test environments
    }
    return null;
  }

  function setDynamicCssRule(key, cssText) {
    if (!key) return false;
    if (!cssText) {
      dynamicRuleMap.delete(key);
    } else {
      dynamicRuleMap.set(key, cssText);
    }
    const sheet = ensureDynamicSheet();
    if (!sheet || typeof sheet.replaceSync !== 'function') return false;
    try {
      sheet.replaceSync([...dynamicRuleMap.values()].join('\n'));
      return true;
    } catch {
      return false;
    }
  }

  function ensurePctBarRule(pctNum) {
    if (pctNum === null || pctNum === undefined || !Number.isFinite(Number(pctNum))) return;
    const clamped = Math.min(100, Math.max(0, Math.round(Number(pctNum))));
    const key = `pct-${clamped}`;
    if (dynamicRuleMap.has(key)) return;
    setDynamicCssRule(key, `.bar > i[data-pct="${clamped}"], .ck-qbar > i[data-pct="${clamped}"] { width: ${clamped}%; }`);
  }

  /* ---------- Safe DOM Helpers ---------- */
  const $ = (s) => (typeof document !== 'undefined' ? document.querySelector(s) : null);

  function setChildren(el, ...nodes) {
    if (!el || typeof el.replaceChildren !== 'function') return;
    const clean = nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false);
    el.replaceChildren(...clean);
  }

  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false || k === 'style') continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = Boolean(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat(Infinity)) {
      if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function iconSvg(name, extraClass = '', size = 14) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', extraClass ? `svg-ic ${extraClass}` : 'svg-ic');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const shapes = ICON_SHAPES[name] || ICON_SHAPES.bolt;
    for (const [tag, attrs] of shapes) {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, v);
      }
      svg.appendChild(node);
    }
    return svg;
  }

  function setBtnContent(target, iconName, labelText) {
    const el = typeof target === 'string' ? $(target) : target;
    if (!el) return;
    const kids = [
      iconName ? iconSvg(iconName) : null,
      labelText !== null && labelText !== undefined && labelText !== ''
        ? h('span', { class: 'btn-label' }, String(labelText))
        : null,
    ].filter(Boolean);
    el.replaceChildren(...kids);
  }

  function toast(t) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = t;
    el.hidden = false;
    clearTimeout(state.timers.toast);
    state.timers.toast = setTimeout(() => {
      el.hidden = true;
    }, 3200);
  }

  function badge(text, kind) {
    return h('span', { class: `badge ${kind || ''}`.trim() }, text);
  }

  function planBadgeEl(planTier) {
    if (!planTier) return null;
    const upper = String(planTier).toUpperCase();
    let cls = 'plan-free';
    if (upper.includes('ULTRA')) cls = 'plan-ultra';
    else if (upper.includes('PRO')) cls = 'plan-pro';
    else if (upper.includes('PLUS') || upper.includes('TEAM')) cls = 'plan-plus';
    return h('span', { class: `ck-plan ${cls}` }, upper);
  }

  function quotaBar(pct) {
    if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) {
      ensurePctBarRule(100);
      return h(
        'span',
        { class: 'bar unknown', title: i18n.tx(state.lang, 'Tính theo gói thuê bao', 'Lượt theo gói / chưa rõ %') },
        h('i', { 'data-pct': '100' })
      );
    }
    const clamped = Math.min(100, Math.max(2, Math.round(Number(pct))));
    ensurePctBarRule(clamped);
    return h('span', { class: `bar ${Number(pct) < 25 ? 'low' : ''}`.trim() }, h('i', { 'data-pct': String(clamped) }));
  }

  async function writeClipboardReliable(text) {
    const str = String(text || '');
    if (!str) throw new Error('Nội dung trống');
    try {
      await callBridge('copy', str);
      return true;
    } catch (err) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        return true;
      }
      throw err;
    }
  }

  /* ---------- Sanitization & Provider Mapping ---------- */
  function isLegacyRemovedModel(m) {
    if (!m) return true;
    const id = String(m.id || '').toLowerCase();
    const disp = String(m.displayName || '').toLowerCase();
    if (!id) return true;
    if (id.startsWith('byom/')) return true;
    if (id.includes('bddevlab') || id.includes('bdvdevlab') || disp.includes('bddevlab') || disp.includes('bdvdevlab')) {
      return true;
    }
    return false;
  }

  function isLegacyRemovedNick(n) {
    if (!n) return true;
    const mode = String(n.authMode || '').toLowerCase();
    if (mode === 'byom-api' || mode === 'byom-chatgpt') return true;
    const hay = `${n.id || ''} ${n.label || ''} ${n.email || ''}`.toLowerCase();
    return Boolean(
      hay.includes('bddevlab') ||
        hay.includes('bdvdevlab') ||
        /\bchatgpt1\b/.test(hay) ||
        hay.includes('gpt-5812f5') ||
        hay.includes('nick chatgpt 1') ||
        hay.includes('nick api (byom)')
    );
  }

  function providerOf(id) {
    const s = String(id || '').toLowerCase();
    if (s.includes('gpt') || s.includes('codex') || /^o[134](-|$)/.test(s)) return 'gpt';
    if (s.includes('claude') || s.includes('opus') || s.includes('sonnet') || s.includes('haiku')) return 'claude';
    if (s.includes('gemini') || s.includes('orchestrator')) return 'gemini';
    return 'other';
  }

  function nickPlatformKey(nick) {
    if (!nick) return 'other';
    const p = String(nick.provider || '').toLowerCase();
    const am = String(nick.authMode || '').toLowerCase();
    if (p === 'gpt' || p === 'codex' || p === 'chatgpt' || p === 'openai' || am === 'codex-home' || am === 'codex-default') {
      return 'gpt';
    }
    if (p === 'antigravity' || p === 'gemini' || p === 'claude' || am.startsWith('ag-')) {
      return 'antigravity';
    }
    return 'other';
  }

  function nickProviderLabel(p, authMode = '') {
    const key = nickPlatformKey({ provider: p, authMode });
    if (key === 'gpt') return 'GPT · Codex';
    if (key === 'antigravity') return 'Antigravity';
    return (i18n.NICK_PROVIDER_LABEL && i18n.NICK_PROVIDER_LABEL[p]) || p || 'Khác';
  }

  function nickColorKey(nick) {
    const key = nickPlatformKey(nick);
    if (key === 'gpt') return 'codex';
    if (key === 'antigravity') return 'gemini';
    return 'other';
  }

  function agentProviderAttr(agent) {
    if (!agent) return 'other';
    const nick = findNick(agent.nickId);
    const m = String(agent.model || '').toLowerCase();
    if (m) {
      if (m.includes('claude') || m.includes('opus') || m.includes('sonnet')) return 'claude';
      if (m.includes('gpt') || m.includes('codex') || /^o[134](-|$)/.test(m)) return 'codex';
      if (m.includes('gemini') || m.includes('orchestrator')) return 'antigravity';
    }
    if (nick) return nickPlatformKey(nick) === 'gpt' ? 'codex' : 'antigravity';
    return 'other';
  }

  function nickMonogram(v) {
    const rawEmail = (v && v.email ? String(v.email) : '').trim();
    const rawTitle = (v && v.primaryTitle ? String(v.primaryTitle) : '').trim();
    const source = rawEmail || rawTitle;
    if (!source) return 'AG';
    if (source.includes('@')) {
      const local = source.split('@')[0] || '';
      const parts = local.split(/[^A-Za-z0-9]+/).filter(Boolean);
      if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
      if (parts.length === 1 && parts[0].length >= 2) return parts[0].slice(0, 2).toUpperCase();
      if (parts.length === 1) return `${parts[0][0].toUpperCase()}1`;
    }
    const cleaned = source.replace(/\([^)]*\)/g, ' ').trim();
    const words = cleaned.match(/[A-Za-zÀ-ỹ]+/g) || [];
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    if (words.length === 1) {
      const w = words[0].toLowerCase();
      if (w === 'codex' || w === 'gpt') return 'GX';
      if (w === 'antigravity') return 'AG';
      if (w === 'claude') return 'CL';
      if (w === 'gemini') return 'GM';
      return words[0].slice(0, 2).toUpperCase();
    }
    return source.slice(0, 2).toUpperCase();
  }

  function modelInfo(id) {
    return state.models.find((m) => m.id === id) || null;
  }

  function findNick(nickId) {
    if (!nickId) return null;
    const exact = state.nicks.find((n) => n.id === nickId);
    if (exact) return exact;
    const byKey = state.nicks.find((n) => n.accountKey && n.accountKey === nickId);
    if (byKey) return byKey;
    return state.nicks.find((n) => Array.isArray(n.aliasIds) && n.aliasIds.includes(nickId)) || null;
  }

  /* ---------- Plan-Tier Model Filtering & Quota Aggregation ---------- */
  function normalizePlanTier(rawTier, nick = null) {
    const upper = String(rawTier || '').trim().toUpperCase();
    if (upper.includes('ULTRA')) return 'ULTRA';
    if (upper.includes('PRO')) return 'PRO';
    if (upper.includes('PLUS') || upper.includes('TEAM')) return 'PLUS';
    if (upper.includes('FREE')) return 'FREE';
    if (nick) {
      if (nickPlatformKey(nick) === 'gpt' && nick.loggedIn) return 'PLUS';
      if (
        nickPlatformKey(nick) === 'antigravity' &&
        nick.loggedIn &&
        Array.isArray(nick.models) &&
        nick.models.some((m) => m.weeklyPercent != null || m.weeklyRemaining)
      ) {
        return 'PRO';
      }
    }
    return nick && nick.loggedIn ? 'FREE' : '';
  }

  function isModelAllowedForNickTier(m, platformKey, tier) {
    if (!m || isLegacyRemovedModel(m)) return false;
    const id = String(m.id || '').toLowerCase();
    const mProv = providerOf(id);

    if (platformKey === 'gpt') {
      if (mProv !== 'gpt') return false;
      if (tier === 'FREE') return id.includes('mini');
      if (tier === 'PLUS') {
        if (id.endsWith('-pro') || id.includes('5.4-pro') || id === 'o3-pro') {
          return m.quotaPercent != null && Number(m.quotaPercent) > 0;
        }
        return true;
      }
      return true;
    }

    if (platformKey === 'antigravity') {
      if (mProv === 'gpt') return false;
      if (tier === 'FREE') {
        if (
          mProv === 'claude' ||
          id.includes('claude') ||
          id.includes('opus') ||
          id.includes('sonnet') ||
          id.includes('neon') ||
          id.includes('carbon') ||
          id.includes('orchestrator') ||
          id.endsWith('-xhigh') ||
          id.endsWith('-high')
        ) {
          return false;
        }
        return true;
      }
      if (tier === 'PRO') {
        if (id.includes('opus') || id.includes('neon') || id.endsWith('-xhigh')) {
          return m.quotaPercent != null && Number(m.quotaPercent) > 0;
        }
        return true;
      }
      return true;
    }
    return true;
  }

  function isModelHasQuota(m) {
    if (!m) return false;
    const qOk = m.quotaPercent == null || Number(m.quotaPercent) > 0;
    const wOk = m.weeklyPercent == null || Number(m.weeklyPercent) > 0;
    return qOk && wOk;
  }

  function modelStrengthScore(m) {
    const id = String((m && m.id) || '').toLowerCase();
    let rank = 10;
    if (id.includes('opus-5') || id.includes('opus')) rank = 95;
    else if (id.includes('neon-xhigh') || id.includes('neon-high') || id.includes('neon')) rank = 92;
    else if (id.includes('5.4-pro') || id === 'o3-pro') rank = 91;
    else if (id.includes('carbon-high') || id.includes('hydrogen-high')) rank = 88;
    else if (id.includes('5.3-codex') || id.includes('5.4')) rank = 86;
    else if (id.includes('sonnet-5') || id.includes('sonnet')) rank = 84;
    else if (id.includes('carbon-medium') || id.includes('hydrogen-medium') || id.includes('5.2-codex')) rank = 76;
    else if (id.includes('orchestrator')) rank = 70;
    else if (id.includes('flash') || id.includes('mini') || id.includes('low')) rank = 50;
    const pct = m && m.quotaPercent != null && Number.isFinite(Number(m.quotaPercent)) ? Number(m.quotaPercent) : 60;
    return rank * 100 + pct;
  }

  function modelsForNickByTier(nick) {
    if (!nick) return { tier: '', avail: [], exhausted: [] };
    if (nick.readyState === 'needs_verification' || nick.disabled) {
      return { tier: normalizePlanTier(nick.planTier, nick) || 'FREE', avail: [], exhausted: [] };
    }
    const platformKey = nickPlatformKey(nick);
    const tier = normalizePlanTier(nick.planTier, nick) || 'FREE';

    const rawAll = Array.isArray(nick.models) ? nick.models.filter((m) => !isLegacyRemovedModel(m)) : [];
    const rawAvail = Array.isArray(nick.availableModels)
      ? nick.availableModels.filter((m) => !isLegacyRemovedModel(m))
      : null;

    const byId = new Map();
    for (const m of rawAll) {
      if (isModelAllowedForNickTier(m, platformKey, tier)) byId.set(m.id, m);
    }
    if (rawAvail) {
      for (const m of rawAvail) {
        if (isModelAllowedForNickTier(m, platformKey, tier) && !byId.has(m.id)) byId.set(m.id, m);
      }
    }

    const availIds = rawAvail
      ? new Set(rawAvail.filter((m) => isModelAllowedForNickTier(m, platformKey, tier) && isModelHasQuota(m)).map((m) => m.id))
      : null;

    const avail = [];
    const exhausted = [];

    for (const m of byId.values()) {
      const canUse = availIds ? availIds.has(m.id) : Boolean((nick.loggedIn || nick.cockpitReady) && isModelHasQuota(m));
      if (canUse && nick.readyState !== 'exhausted' && nick.readyState !== 'offline') {
        avail.push(m);
      } else {
        exhausted.push(m);
      }
    }

    avail.sort((a, b) => modelStrengthScore(b) - modelStrengthScore(a));
    exhausted.sort((a, b) => modelStrengthScore(b) - modelStrengthScore(a));
    return { tier, avail, exhausted };
  }

  function nickAvailableModels(nick) {
    if (!nick) return [];
    return modelsForNickByTier(nick).avail;
  }

  function isNickReady(nick) {
    if (!nick) return false;
    if (nick.readyState === 'needs_verification' || nick.readyState === 'exhausted' || nick.readyState === 'offline') {
      return false;
    }
    if (typeof nick.isReady === 'boolean' && nick.isReady) return true;
    if (nick.cockpitReady && (nick.canSwitchAndPin || nick.canAutoSeedWindow)) return true;
    if (nick.readyState && nick.readyState !== 'ready') return false;
    return Boolean(nick.loggedIn && nick.canPin && nickAvailableModels(nick).length > 0);
  }

  function findNickModel(nick, modelId) {
    if (!nick || !modelId) return null;
    return (
      (nick.availableModels || []).find((m) => m.id === modelId) ||
      (nick.models || []).find((m) => m.id === modelId) ||
      null
    );
  }

  function displayName(id, nick = null) {
    const nm = findNickModel(nick, id);
    if (nm && nm.displayName) return nm.displayName;
    const m = modelInfo(id);
    return m ? m.displayName : id;
  }

  function pinnableNicks() {
    return state.nicks.filter((n) => isNickReady(n));
  }

  function synthesizeQuotaGridFromModels(n) {
    const models = Array.isArray(n && n.models) ? n.models.filter((m) => !isLegacyRemovedModel(m)) : [];
    const hasPct = models.some(
      (m) =>
        (m.quotaPercent !== null && m.quotaPercent !== undefined && Number.isFinite(Number(m.quotaPercent))) ||
        (m.weeklyPercent !== null && m.weeklyPercent !== undefined && Number.isFinite(Number(m.weeklyPercent)))
    );
    if (!hasPct) return null;

    const platform = nickPlatformKey(n);
    if (platform === 'gpt') {
      const sample = models.find((m) => m.quotaPercent != null || m.weeklyPercent != null) || models[0];
      return [
        {
          key: 'gpt-5h',
          label: 'GPT · Codex · 5h',
          pct: sample && sample.quotaPercent != null ? Number(sample.quotaPercent) : null,
          resetAt: (sample && sample.quotaResets) || null,
          blockedByWeekly: false,
          note: null,
        },
        {
          key: 'gpt-weekly',
          label: 'GPT · Codex · Weekly',
          pct: sample && sample.weeklyPercent != null ? Number(sample.weeklyPercent) : null,
          resetAt: (sample && sample.weeklyResets) || null,
          blockedByWeekly: false,
          note: null,
        },
      ];
    }

    const gem = models.find((m) => providerOf(m.id) === 'gemini' && (m.quotaPercent != null || m.weeklyPercent != null));
    const cl = models.find((m) => providerOf(m.id) === 'claude' && (m.quotaPercent != null || m.weeklyPercent != null));
    if (!gem && !cl) return null;

    const cwPct = cl && cl.weeklyPercent != null ? Number(cl.weeklyPercent) : null;
    const c5Raw = cl && cl.quotaPercent != null ? Number(cl.quotaPercent) : null;
    const c5Iso = (cl && cl.quotaResets) || null;
    const claudeBlocked = Boolean(cwPct !== null && cwPct <= 0 && (!c5Iso || c5Raw === null || c5Raw > 0));

    return [
      {
        key: 'gemini-5h',
        label: 'Gemini · 5h',
        pct: gem && gem.quotaPercent != null ? Number(gem.quotaPercent) : null,
        resetAt: (gem && gem.quotaResets) || null,
        blockedByWeekly: false,
        note: null,
      },
      {
        key: 'gemini-weekly',
        label: 'Gemini · Weekly',
        pct: gem && gem.weeklyPercent != null ? Number(gem.weeklyPercent) : null,
        resetAt: (gem && gem.weeklyResets) || null,
        blockedByWeekly: false,
        note: null,
      },
      {
        key: 'claude-5h',
        label: 'Claude · 5h',
        pct: claudeBlocked ? 0 : c5Raw,
        resetAt: c5Iso,
        blockedByWeekly: claudeBlocked,
        note: claudeBlocked ? 'Đã đạt giới hạn tuần (0%)' : null,
      },
      {
        key: 'claude-weekly',
        label: 'Claude · Weekly',
        pct: cwPct,
        resetAt: (cl && cl.weeklyResets) || null,
        blockedByWeekly: false,
        note: null,
      },
    ];
  }

  function normalizeQuotaGridLabels(rawGrid, platformKey) {
    if (!Array.isArray(rawGrid) || !rawGrid.length) return null;
    return rawGrid.map((cell) => {
      if (!cell) return cell;
      let lbl = String(cell.label || '');
      if (platformKey === 'gpt') {
        if (/^codex\s*·\s*5h$/i.test(lbl) || /^gpt\s*·\s*5h$/i.test(lbl)) lbl = 'GPT · Codex · 5h';
        else if (/^codex\s*·\s*weekly$/i.test(lbl) || /^gpt\s*·\s*weekly$/i.test(lbl)) lbl = 'GPT · Codex · Weekly';
      }
      return { ...cell, label: lbl };
    });
  }

  function computeReadyQuotaPct(n, quotaGrid, avail, readyState, isReady, cockpitReady) {
    if (readyState === 'needs_verification' || readyState === 'exhausted' || readyState === 'offline') {
      return 0;
    }
    if (typeof n.readyQuotaPct === 'number' && Number.isFinite(n.readyQuotaPct)) {
      return Math.max(0, Math.min(100, Math.round(n.readyQuotaPct)));
    }
    if (!isReady && !cockpitReady) return 0;

    if (Array.isArray(quotaGrid) && quotaGrid.length) {
      const weeklyMap = new Map();
      for (const c of quotaGrid) {
        if (!c || !c.key) continue;
        if (String(c.key).includes('weekly') && c.pct != null && Number.isFinite(Number(c.pct))) {
          const fam = String(c.key).split('-')[0];
          weeklyMap.set(fam, Number(c.pct));
        }
      }
      const fiveHourPcts = [];
      for (const c of quotaGrid) {
        if (!c || c.blockedByWeekly) continue;
        const k = String(c.key || '').toLowerCase();
        const lbl = String(c.label || '').toLowerCase();
        const is5h = k.includes('5h') || lbl.includes('5h');
        if (!is5h) continue;
        const fam = k.split('-')[0];
        if (weeklyMap.has(fam) && weeklyMap.get(fam) <= 0) continue;
        if (c.pct != null && Number.isFinite(Number(c.pct))) {
          fiveHourPcts.push(Number(c.pct));
        }
      }
      if (fiveHourPcts.length) {
        return Math.max(0, Math.min(100, Math.round(Math.max(...fiveHourPcts))));
      }
    }

    const availPcts = (avail || [])
      .filter((m) => m.quotaPercent != null && Number.isFinite(Number(m.quotaPercent)))
      .map((m) => Number(m.quotaPercent));
    if (availPcts.length) {
      return Math.max(0, Math.min(100, Math.round(Math.max(...availPcts))));
    }

    return avail && avail.length > 0 ? 100 : 0;
  }

  function cockpitNickView(n) {
    const rawEmail = typeof n.email === 'string' ? n.email.trim() : '';
    const rawLabel = typeof n.label === 'string' ? n.label.trim() : '';
    const inferredEmail = rawEmail || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawLabel) ? rawLabel : '');
    const primaryTitle = inferredEmail || rawLabel || n.id;
    let secondaryLabel = '';
    if (inferredEmail && rawLabel && rawLabel.toLowerCase() !== inferredEmail.toLowerCase()) {
      secondaryLabel = rawLabel;
    } else if (n.accountName && String(n.accountName).trim().toLowerCase() !== primaryTitle.toLowerCase()) {
      secondaryLabel = String(n.accountName).trim();
    }

    const platformKey = nickPlatformKey(n);
    const planTier = normalizePlanTier(n.planTier, n);
    const avail = nickAvailableModels(n);

    let readyState = n.readyState || '';
    if (!['ready', 'needs_verification', 'exhausted', 'offline'].includes(readyState)) {
      if (n.loggedIn && n.canPin) {
        readyState = (n.models || []).length > 0 && avail.length === 0 ? 'exhausted' : 'ready';
      } else if (n.cockpitReady) {
        readyState = 'ready';
      } else {
        readyState = 'offline';
      }
    }

    const cockpitReady = Boolean(n.cockpitReady && readyState === 'ready');
    const isReady = isNickReady(n);
    const canAutoSeedWindow = Boolean(
      typeof n.canAutoSeedWindow === 'boolean'
        ? n.canAutoSeedWindow
        : n.cockpitAccountId && cockpitReady && !n.disabled && readyState === 'ready'
    );
    const needsIsolatedInit = Boolean(cockpitReady && !n.loggedIn && !n.canSwitchAndPin && !canAutoSeedWindow);
    const isCurrent =
      typeof n.isCurrent === 'boolean'
        ? n.isCurrent
        : Boolean((n.id === 'ag-default' && n.loggedIn) || (n.pinReason && /active/i.test(n.pinReason)));

    const rawGrid =
      readyState === 'needs_verification'
        ? null
        : Array.isArray(n.quotaGrid) && n.quotaGrid.length > 0
        ? n.quotaGrid
        : synthesizeQuotaGridFromModels(n);
    const quotaGrid = normalizeQuotaGridLabels(rawGrid, platformKey);

    const readyQuotaPct = computeReadyQuotaPct(n, quotaGrid, avail, readyState, isReady, cockpitReady);
    const effectiveExhausted =
      readyState === 'exhausted' ||
      (readyState === 'ready' && (isReady || cockpitReady) && readyQuotaPct <= 0 && Array.isArray(quotaGrid) && quotaGrid.length > 0);
    if (effectiveExhausted && readyState === 'ready') {
      readyState = 'exhausted';
    }

    const canActivate = Boolean(
      n.canActivate ||
        n.cockpitAccountId ||
        n.authMode === 'codex-home' ||
        n.authMode === 'ag-default' ||
        n.authMode === 'codex-default'
    );
    const canAssignTask = Boolean(
      readyState === 'ready' && readyQuotaPct > 0 && (isReady || cockpitReady || n.canSwitchAndPin || canAutoSeedWindow)
    );

    let totalQuotaScore = Number(n.totalQuotaScore);
    if (!Number.isFinite(totalQuotaScore)) {
      if (Array.isArray(quotaGrid) && quotaGrid.length) {
        totalQuotaScore = quotaGrid.reduce(
          (sum, c) => sum + (c && !c.blockedByWeekly && c.pct != null && Number.isFinite(Number(c.pct)) ? Number(c.pct) : 0),
          0
        );
        if (!isReady && !cockpitReady && readyState !== 'exhausted') totalQuotaScore = -1;
      } else if (isReady || cockpitReady) {
        totalQuotaScore = avail.length * 25;
      } else {
        totalQuotaScore = -1;
      }
    }

    const parseEpoch = (v) => {
      if (!v) return 0;
      if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
      const ms = new Date(v).getTime();
      return Number.isNaN(ms) ? 0 : ms;
    };

    const aliasIds = Array.isArray(n.aliasIds) ? n.aliasIds.filter(Boolean) : [];
    const accountKey = n.accountKey || '';

    return {
      nick: n,
      email: inferredEmail,
      primaryTitle,
      secondaryLabel,
      accountKey,
      aliasIds,
      platformKey,
      platformLabel: nickProviderLabel(n.provider, n.authMode),
      readyState,
      isReady: Boolean(isReady && !effectiveExhausted),
      cockpitReady: Boolean(cockpitReady && !effectiveExhausted),
      canAutoSeedWindow: Boolean(canAutoSeedWindow && !effectiveExhausted),
      needsIsolatedInit,
      isCurrent,
      canActivate,
      canAssignTask,
      readyQuotaPct: effectiveExhausted ? 0 : readyQuotaPct,
      planTier,
      verifyUrl: n.verifyUrl || i18n.DEFAULT_VERIFY_URL,
      quotaGrid,
      availModels: effectiveExhausted ? [] : avail,
      totalQuotaScore,
      lastSwitchedAt: n.lastSwitchedAt || null,
      lastRefreshedAt: n.lastRefreshedAt || state.capturedAt || null,
      recentEpoch: Math.max(parseEpoch(n.lastSwitchedAt), parseEpoch(n.lastRefreshedAt)),
    };
  }

  function passesReadyThreshold(viewObj, minPct = state.readyMinPct) {
    if (!viewObj) return false;
    if (viewObj.readyState === 'needs_verification' || viewObj.readyState === 'offline' || viewObj.readyState === 'exhausted') {
      return false;
    }
    if (!viewObj.isReady && !viewObj.cockpitReady && !viewObj.canAutoSeedWindow) return false;
    if (viewObj.readyQuotaPct <= 0) return false;
    return viewObj.readyQuotaPct >= minPct;
  }

  function readyViewsMatchingThreshold(minPct = state.readyMinPct) {
    return state.nicks.map(cockpitNickView).filter((v) => passesReadyThreshold(v, minPct));
  }

  function bestNickForModel(modelId) {
    if (!modelId) return '';
    const pinnable = pinnableNicks();
    const availOwners = pinnable.filter((n) => nickAvailableModels(n).some((m) => m.id === modelId));
    if (availOwners.length === 1) return availOwners[0].id;
    if (availOwners.length > 1) {
      const preferred =
        availOwners.find((n) => n.isCurrent) ||
        availOwners.find((n) => n.id === 'ag-default') ||
        availOwners.find((n) => n.id === 'codex-default') ||
        availOwners[0];
      return preferred ? preferred.id : '';
    }
    const anyOwners = state.nicks.filter(
      (n) => n && ((n.models || []).some((m) => m.id === modelId) || (n.availableModels || []).some((m) => m.id === modelId))
    );
    if (anyOwners.length === 1 && isNickReady(anyOwners[0])) return anyOwners[0].id;
    return '';
  }

  function defaultFirstNickId(excludeNickIds = []) {
    const excluded = new Set(excludeNickIds.filter(Boolean));
    const thresholdReady = readyViewsMatchingThreshold(state.readyMinPct).map((v) => v.nick);
    const candidates = thresholdReady.length ? thresholdReady : pinnableNicks();
    const currentUnused = candidates.find((n) => n.isCurrent && !excluded.has(n.id) && nickAvailableModels(n).length > 0);
    if (currentUnused) return currentUnused.id;
    const unusedWithQuota = candidates.find((n) => !excluded.has(n.id) && nickAvailableModels(n).length > 0);
    if (unusedWithQuota) return unusedWithQuota.id;
    const withQuota = candidates.find((n) => nickAvailableModels(n).length > 0);
    if (withQuota) return withQuota.id;
    return candidates[0] ? candidates[0].id : '';
  }

  function defaultModelForNick(nickId) {
    const nick = findNick(nickId);
    const { avail } = modelsForNickByTier(nick);
    if (!avail.length) return '';
    return avail[0].id;
  }

  function makeNickId(prefix, label) {
    const slug = String(label || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 20);
    const tail = Date.now().toString(36).slice(-4);
    return (slug ? `${prefix}-${slug}-${tail}` : `${prefix}-${tail}`).slice(0, 36);
  }

  /* ---------- AG Multi-Window & Path Planning ---------- */
  function isAgOauthWindowNick(nick) {
    if (!nick || typeof nick !== 'object') return false;
    const mode = String(nick.authMode || '').trim();
    if (mode === 'ag-adc' || mode === 'codex-default' || mode === 'codex-home' || mode === 'ag-windows-user') {
      return false;
    }
    if (mode === 'ag-default' || mode === 'ag-profile') return true;
    if (nick.id && /^ag-ck-/i.test(String(nick.id))) return true;
    const prov = String(nick.provider || '').trim().toLowerCase();
    return prov === 'antigravity' || prov === 'gemini' || prov === 'claude';
  }

  function canUsePrimarySwarmWindow(nick) {
    if (!nick || typeof nick !== 'object') return false;
    if (nick.isCurrent === true) return true;
    if (String(nick.id || '').trim() === 'ag-default') return true;
    return Boolean(nick.canSwitchAndPin && nick.cockpitAccountId);
  }

  function planTaskAgWindows(task) {
    const result = {
      agNicks: [],
      hasDualGoogle: false,
      acc1: null,
      secondaryAgNicks: [],
      singleCockpitNick: null,
      canAutoSeedAllSecondary: false,
    };
    if (!task || !Array.isArray(task.agents)) return result;

    const seenIds = new Set();
    const orderedOauthNicks = [];
    for (const a of task.agents) {
      if (!a || !a.nickId) continue;
      const n = findNick(a.nickId);
      if (!isAgOauthWindowNick(n)) continue;
      const nid = String(n.id || '').trim();
      if (!nid || seenIds.has(nid)) continue;
      seenIds.add(nid);
      orderedOauthNicks.push(n);
    }
    result.agNicks = orderedOauthNicks;
    if (!orderedOauthNicks.length) return result;

    const eligiblePrimary = orderedOauthNicks.filter((n) => canUsePrimarySwarmWindow(n));
    const primaryNick =
      eligiblePrimary.find((n) => n.isCurrent === true) ||
      eligiblePrimary.find((n) => String(n.id || '').trim() === 'ag-default') ||
      eligiblePrimary[0] ||
      null;

    const primarySwarmNickId = primaryNick ? String(primaryNick.id).trim() : null;
    const secondaryAgNicks = orderedOauthNicks.filter((n) => String(n.id || '').trim() !== primarySwarmNickId);

    result.acc1 = primaryNick;
    result.secondaryAgNicks = secondaryAgNicks;
    result.hasDualGoogle = Boolean(primaryNick && secondaryAgNicks.length > 0);
    result.singleCockpitNick = primaryNick && secondaryAgNicks.length === 0 ? primaryNick : null;
    result.canAutoSeedAllSecondary =
      secondaryAgNicks.length > 0 &&
      secondaryAgNicks.every((n) => Boolean(n.canAutoSeedWindow || n.cockpitReady || (n.loggedIn && n.canPin)));
    return result;
  }

  function analyzeTaskGoogleAccounts(task) {
    return planTaskAgWindows(task);
  }

  function agProfileNicksInTask(task) {
    return planTaskAgWindows(task).secondaryAgNicks;
  }

  function isConversationsFolderPath(rawPath) {
    const s = String(rawPath || '').trim();
    if (!s) return true;
    const norm = s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const defConvs = String((state.ag && state.ag.conversationsDir) || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase();
    if (defConvs && norm === defConvs) return true;
    if (norm.endsWith('/.gemini/antigravity/conversations') || norm.endsWith('/antigravity/conversations')) return true;
    if (norm === '~/.gemini/antigravity/conversations') return true;
    if (/\.(pb|db)$/i.test(norm) && norm.includes('/conversations/')) return true;
    return false;
  }

  function resolveTaskCodeDir(rawPath) {
    const p = String(rawPath || '').trim();
    if (!p || isConversationsFolderPath(p)) return undefined;
    return p;
  }

  function availSummaryText() {
    const readyViews = readyViewsMatchingThreshold(state.readyMinPct);
    if (state.nicks.length) {
      let pairs = 0;
      readyViews.forEach((v) => {
        pairs += v.availModels.length;
      });
      return i18n.tx(
        state.lang,
        `${readyViews.length} nick đạt ngưỡng · ${pairs} model sẵn sàng`,
        `${readyViews.length} nick sẵn sàng · ${pairs} model còn lượt`
      );
    }
    return `${state.available.length} model`;
  }

  function applyNickCatalog(cat) {
    const rawNicks = Array.isArray(cat && cat.nicks) ? cat.nicks.filter((n) => !isLegacyRemovedNick(n)) : [];
    const availMap = new Map(
      (Array.isArray(cat && cat.availableNickModels) ? cat.availableNickModels : [])
        .filter((n) => !isLegacyRemovedNick(n))
        .map((n) => [n.id, n])
    );
    state.nicks = rawNicks.map((n) => {
      const normProvider = nickPlatformKey(n) === 'gpt' ? 'gpt' : nickPlatformKey(n) === 'antigravity' ? 'antigravity' : n.provider;
      const models = Array.isArray(n.models) ? n.models.filter((m) => !isLegacyRemovedModel(m)) : [];
      let availableModels = Array.isArray(n.availableModels)
        ? n.availableModels.filter((m) => !isLegacyRemovedModel(m))
        : null;
      if (!availableModels && availMap.has(n.id) && Array.isArray(availMap.get(n.id).models)) {
        availableModels = availMap.get(n.id).models.filter((m) => !isLegacyRemovedModel(m));
      }
      const baseNick = { ...n, provider: normProvider, models };
      if (availableModels) baseNick.availableModels = availableModels;
      const tierFiltered = modelsForNickByTier(baseNick);
      return {
        ...baseNick,
        models: [...tierFiltered.avail, ...tierFiltered.exhausted],
        availableModels: tierFiltered.avail,
      };
    });
    state.availableNickModels = state.nicks.filter((n) => isNickReady(n));
    notify({ type: 'NICK_CATALOG_APPLIED' });
  }

  /* ---------- Real-Time State Event Handling (onStateEvent) ---------- */
  function applyTaskProgressPayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    const taskId = payload.taskId || payload.id || null;
    if (!taskId) return;

    const patchTask = (target) => {
      if (!target || target.id !== taskId) return false;
      if (payload.status && ['todo', 'running', 'done'].includes(payload.status)) {
        target.status = payload.status;
      }
      if (payload.conversationId) {
        target.conversationId = payload.conversationId;
        target.chatMode = 'existing';
      }
      if (Array.isArray(payload.secondarySessions)) {
        target.secondarySessions = payload.secondarySessions;
      }
      if (payload.agentStates && typeof payload.agentStates === 'object') {
        target.agentStates = { ...(target.agentStates || {}), ...payload.agentStates };
      } else if (payload.agentName && payload.agentState) {
        target.agentStates = { ...(target.agentStates || {}), [payload.agentName]: payload.agentState };
      }
      if (payload.runState) {
        target.runState = payload.runState;
      }
      if (payload.updatedAt) {
        target.updatedAt = payload.updatedAt;
      }
      return true;
    };

    let matched = false;
    for (const t of state.tasks) {
      if (patchTask(t)) matched = true;
    }
    if (!matched && payload.task && typeof payload.task === 'object') {
      state.tasks.unshift(payload.task);
    }

    // Update S.current non-destructively without clobbering user edits in Drawer
    if (state.current && state.current.id === taskId) {
      patchTask(state.current);
    }
  }

  let catalogRefreshDebounceTimer = null;

  function cancelCatalogRefreshDebounce() {
    if (catalogRefreshDebounceTimer !== null) {
      clearTimeout(catalogRefreshDebounceTimer);
      catalogRefreshDebounceTimer = null;
    }
  }

  function bindStateEvents({ onCatalogRefresh, onTaskProgress, onAccountSwitched, onOfficeAgents, onError } = {}) {
    const subFn =
      (typeof window !== 'undefined' && window.team && typeof window.team.onStateEvent === 'function' && window.team.onStateEvent.bind(window.team)) ||
      getBridgeFn('onStateEvent');
    if (!subFn) return () => {};

    const scheduleCatalogRefresh = () => {
      clearTimeout(catalogRefreshDebounceTimer);
      catalogRefreshDebounceTimer = setTimeout(() => {
        if (typeof onCatalogRefresh === 'function') onCatalogRefresh();
      }, 220);
    };

    return subFn((evt) => {
      if (!evt || typeof evt !== 'object') return;
      const type = String(evt.type || evt.event || '').trim();
      const payload = evt.payload !== undefined ? evt.payload : evt;

      if (type === 'event.data_changed' || type === 'cockpit:changed' || type === 'nick:updated') {
        scheduleCatalogRefresh();
        return;
      }
      if (type === 'event.account_switched' || type === 'cockpit:switched') {
        scheduleCatalogRefresh();
        if (typeof onAccountSwitched === 'function') onAccountSwitched(payload);
        return;
      }
      if (type === 'task:progress' || type === 'task.progress') {
        applyTaskProgressPayload(payload);
        notify({ type: 'TASK_PROGRESS', payload });
        if (typeof onTaskProgress === 'function') onTaskProgress(payload);
        return;
      }
      if (type === 'office:agents') {
        if (typeof onOfficeAgents === 'function') onOfficeAgents(payload);
        return;
      }
      if (type === 'cockpit:error' || type === 'event.switch_error') {
        if (typeof onError === 'function') onError(payload);
      }
    });
  }

  const api = {
    state,
    getState: () => state,
    setState,
    subscribe,
    dispatch,
    getBridgeFn,
    callBridge,
    setDynamicCssRule,
    ensurePctBarRule,
    $,
    setChildren,
    h,
    iconSvg,
    setBtnContent,
    toast,
    badge,
    planBadgeEl,
    quotaBar,
    writeClipboardReliable,
    isLegacyRemovedModel,
    isLegacyRemovedNick,
    providerOf,
    nickPlatformKey,
    nickProviderLabel,
    nickColorKey,
    agentProviderAttr,
    nickMonogram,
    modelInfo,
    findNick,
    normalizePlanTier,
    isModelAllowedForNickTier,
    isModelHasQuota,
    modelStrengthScore,
    modelsForNickByTier,
    nickAvailableModels,
    isNickReady,
    findNickModel,
    displayName,
    pinnableNicks,
    synthesizeQuotaGridFromModels,
    normalizeQuotaGridLabels,
    computeReadyQuotaPct,
    cockpitNickView,
    passesReadyThreshold,
    readyViewsMatchingThreshold,
    bestNickForModel,
    defaultFirstNickId,
    defaultModelForNick,
    makeNickId,
    isAgOauthWindowNick,
    canUsePrimarySwarmWindow,
    planTaskAgWindows,
    analyzeTaskGoogleAccounts,
    agProfileNicksInTask,
    isConversationsFolderPath,
    resolveTaskCodeDir,
    availSummaryText,
    applyNickCatalog,
    applyTaskProgressPayload,
    bindStateEvents,
    cancelCatalogRefreshDebounce,
  };

  AGY.store = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
