'use strict';

/* global api */ // exposed by preload via contextBridge as window.api / window.agy
const $ = (s) => document.querySelector(s);

function getBridgeFn(name) {
  if (typeof window !== 'undefined') {
    if (window.agy && typeof window.agy[name] === 'function') return window.agy[name].bind(window.agy);
    if (window.api && typeof window.api[name] === 'function') return window.api[name].bind(window.api);
  }
  if (typeof api !== 'undefined' && api && typeof api[name] === 'function') return api[name].bind(api);
  return null;
}

async function callBridge(name, ...args) {
  const fn = getBridgeFn(name);
  if (!fn) throw new Error(`Kênh IPC "${name}" chưa sẵn sàng.`);
  return fn(...args);
}

const DRAWER_PRESETS = {
  compact: { width: 680, height: 580 },
  medium: { width: 840, height: 680 },
  wide: { width: 1160, height: 750 },
};

const S = {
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
  overlay: { enabled: false, visible: false },
  lastSeq: 0,
  chatPollToken: 0,
  timers: {},
};

const tx = (genz, std) => (S.lang === 'genz' ? genz : std);

const NICK_PROVIDER_LABEL = {
  antigravity: 'Antigravity',
  gemini: 'Antigravity',
  claude: 'Antigravity',
  gpt: 'GPT · Codex',
  codex: 'GPT · Codex',
  chatgpt: 'GPT · Codex',
  openai: 'GPT · Codex',
  other: 'Khác',
};

const DEFAULT_VERIFY_URL = 'https://accounts.google.com/AccountChooser';

function nickModeDesc(mode) {
  switch (mode) {
    case 'ag-profile':
      return tx(
        'Mở một cửa sổ Antigravity độc lập (--user-data-dir riêng) để đăng nhập Google Acc #2 và chạy song song với nick chính.',
        'Tạo cửa sổ Antigravity độc lập với thư mục dữ liệu riêng để đăng nhập tài khoản Google phụ.'
      );
    case 'codex-home':
      return tx(
        'Tạo thêm hồ sơ GPT · Codex cô lập qua CODEX_HOME riêng, đổi auth nhanh hoặc chạy song song không đụng phiên.',
        'Tạo hồ sơ GPT · Codex độc lập cô lập qua CODEX_HOME riêng để chạy song song.'
      );
    case 'ag-adc':
      return tx(
        'Cô lập xác thực Google Cloud ADC và hạn mức theo GCP Project riêng (cần cài sẵn gcloud CLI).',
        'Cô lập xác thực Google Cloud ADC theo GCP Project riêng.'
      );
    default:
      return '';
  }
}

/* ---------- DOM helper (CSP-safe: never sets style attribute) ---------- */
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
  for (const c of kids.flat()) {
    if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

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
  list: [
    ['path', { d: 'M3 4.5H13M3 8H13M3 11.5H13' }],
  ],
  palette: [
    ['path', { d: 'M8 2.4a5.6 5.6 0 1 0 0 11.2c.83 0 1.4-.57 1.4-1.32 0-.35-.13-.66-.35-.9-.21-.24-.33-.53-.33-.86 0-.73.6-1.32 1.35-1.32h1.53A2.4 2.4 0 0 0 14 6.8C14 4.37 11.31 2.4 8 2.4Z' }],
    ['circle', { cx: '5.6', cy: '6.6', r: '0.75', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '8', cy: '5.2', r: '0.75', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '10.4', cy: '6.6', r: '0.75', fill: 'currentColor', stroke: 'none' }],
  ],
};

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
  const kids = [];
  if (iconName) kids.push(iconSvg(iconName));
  if (labelText !== null && labelText !== undefined && labelText !== '') {
    kids.push(h('span', { class: 'btn-label' }, String(labelText)));
  }
  el.replaceChildren(...kids);
}

/* ---------- Sanitization & Unified Provider Mapping (No BYOM / No BDDevLab) ---------- */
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
  if (
    hay.includes('bddevlab') ||
    hay.includes('bdvdevlab') ||
    /\bchatgpt1\b/.test(hay) ||
    hay.includes('gpt-5812f5') ||
    hay.includes('nick chatgpt 1') ||
    hay.includes('nick api (byom)')
  ) {
    return true;
  }
  return false;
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
  return NICK_PROVIDER_LABEL[p] || p || 'Khác';
}

function nickColorKey(nick) {
  const key = nickPlatformKey(nick);
  if (key === 'gpt') return 'codex';
  if (key === 'antigravity') return 'gemini';
  return 'other';
}

function providerCssVar(key) {
  switch (String(key || '').toLowerCase()) {
    case 'gemini':
    case 'antigravity':
      return 'var(--gemini)';
    case 'codex':
    case 'gpt':
    case 'chatgpt':
      return 'var(--codex)';
    case 'claude':
      return 'var(--claude)';
    case 'github':
      return 'var(--github)';
    default:
      return 'var(--other)';
  }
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
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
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

let lastDrawerTrigger = null;
let lastDrawerTriggerTaskId = null;
let lastDrawerTriggerId = null;
let closeThemePop = null;

function isElementVisible(el) {
  if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.closest('[hidden]')) return false;
  const cs = window.getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  return el.getClientRects().length > 0;
}

function getDrawerFocusableElements(drawer) {
  if (!drawer || drawer.hidden) return [];
  const nodes = drawer.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
  );
  return Array.from(nodes).filter((el) => isElementVisible(el));
}

function modelInfo(id) {
  return S.models.find((m) => m.id === id) || null;
}

function findNick(nickId) {
  if (!nickId) return null;
  const exact = S.nicks.find((n) => n.id === nickId);
  if (exact) return exact;
  return S.nicks.find((n) => Array.isArray(n.aliasIds) && n.aliasIds.includes(nickId)) || null;
}

/* ---------- Strict Plan-Tier Model Filtering per Nick ---------- */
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
    if (tier === 'FREE') {
      return id.includes('mini');
    }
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
  if (nick.cockpitReady && nick.canSwitchAndPin) return true;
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
  return S.nicks.filter((n) => isNickReady(n));
}

function passesReadyThreshold(viewObj, minPct = S.readyMinPct) {
  if (!viewObj) return false;
  if (viewObj.readyState === 'needs_verification' || viewObj.readyState === 'offline' || viewObj.readyState === 'exhausted') {
    return false;
  }
  if (!viewObj.isReady && !viewObj.cockpitReady) return false;
  if (viewObj.readyQuotaPct <= 0) return false;
  return viewObj.readyQuotaPct >= minPct;
}

function readyViewsMatchingThreshold(minPct = S.readyMinPct) {
  return S.nicks.map(cockpitNickView).filter((v) => passesReadyThreshold(v, minPct));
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
  const anyOwners = S.nicks.filter(
    (n) => n && ((n.models || []).some((m) => m.id === modelId) || (n.availableModels || []).some((m) => m.id === modelId))
  );
  if (anyOwners.length === 1 && isNickReady(anyOwners[0])) return anyOwners[0].id;
  return '';
}

function defaultFirstNickId(excludeNickIds = []) {
  const excluded = new Set(excludeNickIds.filter(Boolean));
  const thresholdReady = readyViewsMatchingThreshold(S.readyMinPct).map((v) => v.nick);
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

function pinModeShort(nick) {
  if (!nick) return '';
  switch (nick.authMode) {
    case 'codex-default':
      return 'GPT · Codex #1 (~/.codex)';
    case 'codex-home':
      return 'CODEX_HOME cô lập';
    case 'ag-profile':
      return nick.cockpitAccountId && !nick.loggedIn ? 'Cockpit Tools' : 'Cửa sổ AG riêng';
    case 'ag-adc':
      return 'Google Cloud ADC';
    case 'ag-default':
      return 'AG Chính (Cockpit)';
    default:
      return nick.cockpitAccountId ? 'Cockpit Tools' : nick.authMode || 'Mặc định';
  }
}

function authModeReadable(mode, nick = null) {
  if (nick && nick.cockpitAccountId && mode === 'ag-profile' && !nick.loggedIn) {
    return 'Hồ sơ Cockpit';
  }
  switch (mode) {
    case 'ag-default':
      return 'AG Chính';
    case 'ag-profile':
      return 'Cửa sổ AG riêng';
    case 'ag-adc':
      return 'Google Cloud ADC';
    case 'codex-default':
      return 'GPT · Codex Chính';
    case 'codex-home':
      return 'GPT · Codex Cô lập';
    default:
      return mode || 'Mặc định';
  }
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

/* ---------- Time & Countdown Formatters ---------- */
function fmtReset(iso) {
  if (!iso) return tx('chưa báo giờ hồi', 'không rõ giờ reset');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const mins = Math.round((d - Date.now()) / 60000);
  const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  if (mins <= 0) return `reset ${hm}`;
  const left = mins >= 60 ? `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}` : `${mins}p`;
  return `reset ${hm} (${left})`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
}

function fmtDateTimeCockpit(val) {
  if (!val) return '';
  const num = typeof val === 'number' ? (val < 1e12 ? val * 1000 : val) : val;
  const d = new Date(num);
  if (Number.isNaN(d.getTime())) return String(val);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
}

function fmtCockpitCountdown(resetAt, note, blockedByWeekly) {
  if (blockedByWeekly && note) return note;
  if (resetAt) {
    const raw = typeof resetAt === 'number' ? (resetAt < 1e12 ? resetAt * 1000 : resetAt) : resetAt;
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      const diffMs = d.getTime() - Date.now();
      if (diffMs <= 0) return note || tx('Sắp hồi lượt', 'Đang hồi lượt');
      const totalMins = Math.max(1, Math.round(diffMs / 60000));
      if (totalMins >= 1440) {
        const days = Math.floor(totalMins / 1440);
        const hrs = Math.floor((totalMins % 1440) / 60);
        return hrs > 0 ? `${days}d ${hrs}h` : `${days}d`;
      }
      if (totalMins >= 60) {
        const hrs = Math.floor(totalMins / 60);
        const mins = totalMins % 60;
        return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
      }
      return `${totalMins}m`;
    }
  }
  if (note) return note;
  return '—';
}

function toast(t) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = t;
  el.hidden = false;
  clearTimeout(S.timers.toast);
  S.timers.toast = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

function quotaBar(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) {
    const bar = h('span', { class: 'bar unknown', title: tx('Tính theo gói thuê bao', 'Lượt theo gói / chưa rõ %') }, h('i'));
    bar.firstChild.style.width = '100%';
    return bar;
  }
  const n = Number(pct);
  const bar = h('span', { class: `bar ${n < 25 ? 'low' : ''}` }, h('i'));
  bar.firstChild.style.width = `${Math.min(100, Math.max(2, n))}%`;
  return bar;
}

function badge(text, kind) {
  return h('span', { class: `badge ${kind || ''}` }, text);
}

/* ---------- Cockpit Nick Normalization & Quota Telemetry ---------- */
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
  const needsIsolatedInit = Boolean(cockpitReady && !n.loggedIn && !n.canSwitchAndPin);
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
    readyState === 'exhausted' || (readyState === 'ready' && (isReady || cockpitReady) && readyQuotaPct <= 0 && Array.isArray(quotaGrid) && quotaGrid.length > 0);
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
    readyState === 'ready' && readyQuotaPct > 0 && (isReady || cockpitReady || n.canSwitchAndPin)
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

  return {
    nick: n,
    email: inferredEmail,
    primaryTitle,
    secondaryLabel,
    platformKey,
    platformLabel: nickProviderLabel(n.provider, n.authMode),
    readyState,
    isReady: Boolean(isReady && !effectiveExhausted),
    cockpitReady: Boolean(cockpitReady && !effectiveExhausted),
    needsIsolatedInit,
    isCurrent,
    canActivate,
    canAssignTask,
    readyQuotaPct: effectiveExhausted ? 0 : readyQuotaPct,
    planTier,
    verifyUrl: n.verifyUrl || DEFAULT_VERIFY_URL,
    quotaGrid,
    availModels: effectiveExhausted ? [] : avail,
    totalQuotaScore,
    lastSwitchedAt: n.lastSwitchedAt || null,
    lastRefreshedAt: n.lastRefreshedAt || S.capturedAt || null,
    recentEpoch: Math.max(parseEpoch(n.lastSwitchedAt), parseEpoch(n.lastRefreshedAt)),
  };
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

/* ---------- Ready Threshold Range State (0%..90%, step 5%) ---------- */
const READY_THRESHOLD_PRESETS = [
  [0, 'Mọi nick >0%'],
  [30, '>= 30%'],
  [60, '>= 60%'],
  [80, '>= 80%'],
];

function formatReadyMinLabel(pct) {
  const n = Number(pct) || 0;
  return n <= 0 ? '> 0%' : `>= ${n}%`;
}

function setReadyMinPct(rawVal, { save = true, sourceId = '' } = {}) {
  const numeric = Number(rawVal);
  const clamped = Number.isFinite(numeric)
    ? Math.min(90, Math.max(0, Math.round(numeric / 5) * 5))
    : 5;
  S.readyMinPct = clamped;
  if (save) {
    try {
      localStorage.setItem('agy_ready_min_pct', String(clamped));
    } catch {
      // ignore storage errors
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
    if (el) el.textContent = formatReadyMinLabel(clamped);
  });
  document.querySelectorAll('.ready-preset-btn[data-ready-pct]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.readyPct) === clamped);
  });

  renderTopbarState();
  renderBoardStatsOnly();
  if (S.view === 'accounts') {
    const allViews = S.nicks.map(cockpitNickView);
    updateCockpitReadyBannerChips(allViews);
  }
  if (S.current && !$('#drawer').hidden) {
    updateDrawerReadyNickChips();
  }
}

/* ---------- Direct Native Antigravity Launchers (Agent · IDE · CLI) ---------- */
function isConversationsFolderPath(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return true;
  const norm = s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const defConvs = String((S.ag && S.ag.conversationsDir) || '')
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

function activeProjectDirContext() {
  const drawer = $('#drawer');
  const projInput = $('#d-project');
  if (drawer && !drawer.hidden && projInput && projInput.value) {
    return resolveTaskCodeDir(projInput.value);
  }
  return undefined;
}

async function launchAgAgent(opts = {}, btn = null) {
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
    toast((r && r.hint) || tx('Đã mở & đưa AG Agent gốc lên tiền cảnh!', 'Đã mở AG Agent gốc.'));
    setTimeout(refreshStatus, 2500);
  } catch (e) {
    toast(e.message || 'Không mở được AG Agent gốc');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function launchAgIde(rawProjectDir = '', btn = null) {
  if (btn) btn.disabled = true;
  const projectDir = resolveTaskCodeDir(rawProjectDir);
  try {
    const openIdeFn = getBridgeFn('openAgIde');
    const r = openIdeFn
      ? await openIdeFn(projectDir)
      : await callBridge('surfaceLogin', 'antigravity', 'ide', projectDir ? { projectDir } : {});
    toast(
      (r && r.hint) ||
        (projectDir
          ? tx('Đã mở AG IDE tại thư mục dự án đã chọn!', 'Đã mở AG IDE với thư mục dự án.')
          : tx('Đã mở & đưa AG IDE lên tiền cảnh!', 'Đã mở AG IDE.'))
    );
    setTimeout(refreshStatus, 2500);
  } catch (e) {
    toast(e.message || 'Không mở được AG IDE');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function launchAgCli(rawProjectDir = '', btn = null) {
  if (btn) btn.disabled = true;
  const projectDir = resolveTaskCodeDir(rawProjectDir);
  try {
    const openCliFn = getBridgeFn('openAgCli');
    const r = openCliFn
      ? await openCliFn(projectDir)
      : await callBridge('surfaceLogin', 'antigravity', 'cli', projectDir ? { projectDir } : {});
    toast(
      (r && r.hint) ||
        (projectDir
          ? tx('Đã mở cửa sổ AG CLI (agy) tại thư mục dự án!', 'Đã mở cửa sổ AG CLI tại thư mục dự án.')
          : tx('Đã mở cửa sổ AG CLI (agy) thực thi độc lập!', 'Đã mở cửa sổ AG CLI.'))
    );
    setTimeout(refreshStatus, 2500);
  } catch (e) {
    toast(e.message || 'Không mở được AG CLI');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ---------- Resizable Drawer & Tile Scale (200px..360px) ---------- */
function clampDrawerDimensions(w, h) {
  const vw = Math.max(420, window.innerWidth || 1280);
  const vh = Math.max(420, window.innerHeight || 800);
  const maxW = Math.floor(vw * 0.96);
  const minW = Math.min(540, maxW);
  const maxH = Math.floor(vh * 0.95);
  const minH = Math.min(480, maxH);
  const width = Math.round(Math.min(maxW, Math.max(minW, Number(w) || DRAWER_PRESETS.medium.width)));
  const height = Math.round(Math.min(maxH, Math.max(minH, Number(h) || DRAWER_PRESETS.medium.height)));
  return { width, height };
}

function applyDrawerSize(w, h, { preset = null, save = true } = {}) {
  const { width, height } = clampDrawerDimensions(w, h);
  S.drawerSize = { width, height, preset };
  const drawer = $('#drawer');
  if (drawer) {
    drawer.style.width = `${width}px`;
    drawer.style.height = `${height}px`;
  }
  document.querySelectorAll('.size-preset-btn').forEach((btn) => {
    btn.classList.toggle('active', Boolean(preset) && btn.dataset.drawerPreset === preset);
  });
  if (save) {
    try {
      localStorage.setItem('agy_drawer_size', JSON.stringify(S.drawerSize));
    } catch {
      // ignore storage errors
    }
  }
  return { width, height };
}

function applyTileScale(px, { save = true } = {}) {
  const clamped = Math.round(Math.min(360, Math.max(200, Number(px) || 240)));
  S.tileScale = clamped;
  const grid = $('#d-agents');
  if (grid) {
    grid.style.setProperty('--agent-tile-min', `${clamped}px`);
  }
  const slider = $('#d-tile-scale');
  if (slider && Number(slider.value) !== clamped) slider.value = String(clamped);
  const valEl = $('#d-tile-scale-val');
  if (valEl) valEl.textContent = `${clamped}px`;
  if (save) {
    try {
      localStorage.setItem('agy_agent_tile_min', String(clamped));
    } catch {
      // ignore storage errors
    }
  }
  return clamped;
}

function setDrawerSizeAndMeasure(w, h) {
  const applied = applyDrawerSize(w, h, { preset: null, save: true });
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
  } catch {
    // ignore storage errors
  }

  applyDrawerSize(S.drawerSize.width, S.drawerSize.height, { preset: S.drawerSize.preset, save: false });
  applyTileScale(S.tileScale, { save: false });

  document.querySelectorAll('.size-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.drawerPreset;
      const p = DRAWER_PRESETS[key];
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
        // ignore capture errors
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

/* ---------- Topbar Command Deck & One-Way Reactive Sync ---------- */
function renderTopbarState() {
  updateConnLabel();

  const readyCount = readyViewsMatchingThreshold(S.readyMinPct).length;
  const tabBoard = $('#tab-board');
  if (tabBoard) {
    tabBoard.replaceChildren(
      h('span', {}, 'Việc'),
      h('span', { class: 'tab-badge' }, String(S.tasks.length))
    );
  }

  const tabOffice = $('#tab-office');
  if (tabOffice) {
    const officeUp = Boolean(S.office && S.office.running);
    tabOffice.replaceChildren(
      ...[
        h('span', {}, 'Văn phòng'),
        officeUp ? h('span', { class: 'tab-badge ok' }, '3D') : null,
      ].filter(Boolean)
    );
  }

  const tabAccounts = $('#tab-accounts');
  if (tabAccounts) {
    tabAccounts.replaceChildren(
      h('span', {}, 'Tài khoản'),
      h(
        'span',
        { class: `tab-badge ${readyCount > 0 ? 'ok' : ''}`.trim() },
        `${readyCount} ${tx('sẵn sàng', 'sẵn sàng')}`
      )
    );
  }

  const activePill = $('#top-active-nick');
  if (activePill) {
    const allViews = S.nicks.map(cockpitNickView);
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
      activePill.replaceChildren(
        ...[
          h('span', { class: 'top-nick-dot', 'aria-hidden': 'true' }),
          h('span', { id: 'top-nick-email', class: 'top-nick-email' }, activeAg.primaryTitle),
          activeAg.planTier ? planBadgeEl(activeAg.planTier) : null,
          activeAg.readyState === 'ready' || activeAg.readyState === 'exhausted'
            ? h('span', { class: `top-nick-pct ${pctCls}`.trim() }, `${activeAg.readyQuotaPct}%`)
            : null,
        ].filter(Boolean)
      );
      activePill.title = tx(
        `Đang bật: ${activeAg.primaryTitle} (${activeAg.planTier || activeAg.platformLabel}) — bấm để đổi hoặc kích hoạt nick khác`,
        `Tài khoản đang bật: ${activeAg.primaryTitle} — bấm để quản lý hoặc chuyển tài khoản`
      );
    } else {
      activePill.classList.remove('is-live');
      activePill.replaceChildren(
        h('span', { class: 'top-nick-dot', 'aria-hidden': 'true' }),
        h('span', { id: 'top-nick-email', class: 'top-nick-email' }, tx('Chọn nick Antigravity', 'Chưa có nick đang bật'))
      );
    }
  }
}

function updateConnLabel() {
  const el = $('#conn');
  if (!el) return;
  el.textContent = S.ag.connected
    ? tx('AG Trực tiếp', 'AG Daemon Trực tiếp')
    : tx('AG Chế độ Copy', 'AG: Chế độ Copy');
  el.classList.toggle('ok', Boolean(S.ag.connected));
}

function syncDispatchButtonLabel() {
  const dispatchBtn = $('#d-dispatch');
  if (!dispatchBtn) return;
  setBtnContent(
    dispatchBtn,
    'bolt',
    S.ag.connected
      ? tx('Chốt giao việc · Đẩy thẳng Chat AG', 'Giao việc · Đẩy thẳng Chat AG')
      : tx('Chốt giao việc · Copy Prompt', 'Giao việc · Copy Prompt')
  );
}

function syncAllViews() {
  renderTopbarState();
  renderBoard();
  if (S.view === 'accounts') {
    renderCockpitOverview();
    renderDualAccountsSection();
  }
  if (S.current && !$('#drawer').hidden) {
    $('#d-avail').textContent = availSummaryText();
    syncDispatchButtonLabel();
    renderConvSelector();
    const agentsBox = $('#d-agents');
    const active = document.activeElement;
    const isTypingInAgent =
      Boolean(agentsBox && active && agentsBox.contains(active)) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT');
    if (!isTypingInAgent) {
      if (!S.dirty) ensureAgentNickDefaults(S.current);
      renderAgents();
    } else {
      renderReadyNicksQuickBar();
    }
    syncAg2CopyButton();
  }
}

/* ---------- Language Vibe Switcher ---------- */
function setLang(mode) {
  S.lang = mode === 'std' ? 'std' : 'genz';
  try {
    localStorage.setItem('agy_lang_vibe', S.lang);
  } catch {
    // ignore
  }
  applyLangUI();
}

function applyLangUI() {
  const setTxt = (sel, genz, std) => {
    const el = $(sel);
    if (el) el.textContent = tx(genz, std);
  };
  setBtnContent('#btn-lang', 'sliders', tx('Vibe: GenZ', 'Vibe: Chuẩn'));
  setBtnContent('#btn-theme', 'palette', tx('Đổi màu', 'Giao diện'));
  setTxt('#lbl-theme-bg', 'Tông nền', 'Chế độ nền');
  setTxt('#lbl-theme-accent', 'Màu nhấn', 'Màu chủ đạo');
  setBtnContent('#btn-new', 'plus', tx('Lên kèo mới', 'Việc mới'));
  setBtnContent('#top-open-ag-agent', 'bolt', 'AG Agent');
  setBtnContent('#top-open-ag-ide', 'code', 'AG IDE');
  setBtnContent('#top-open-ag-cli', 'terminal', 'AG CLI');

  setBtnContent('#layout-pill-columns', 'columns', tx('Chia 3 cột', 'Chia 3 cột'));
  setBtnContent('#layout-pill-grid', 'grid', tx('Lưới thẻ rộng', 'Lưới thẻ rộng'));
  setBtnContent('#layout-pill-list', 'list', tx('Danh sách điều phối', 'Danh sách điều phối'));

  const boardSearchEl = $('#board-search');
  if (boardSearchEl) {
    boardSearchEl.placeholder = tx(
      'Lọc nhanh việc, mục tiêu, email nick...',
      'Tìm công việc theo tiêu đề, mục tiêu hoặc email...'
    );
  }

  setTxt('[data-col-title="todo"]', 'Hàng đợi', 'Hàng đợi');
  setTxt('[data-col-title="running"]', 'Đang cày', 'Đang chạy');
  setTxt('[data-col-title="done"]', 'Đã chốt', 'Hoàn thành');

  setBtnContent('#office-floor-btn', 'folder', tx('Đổi floor', 'Đổi thư mục'));
  setBtnContent('#office-reload', 'refresh', tx('Tải lại', 'Tải lại'));
  setBtnContent('#office-pw', 'copy', tx('Copy pass', 'Copy mật khẩu'));
  setBtnContent('#office-ext', 'external', tx('Mở trình duyệt', 'Mở ngoài'));
  setTxt('#office-empty-title', 'Văn phòng 3D đang nghỉ', 'Agent Office đang tắt');
  setTxt(
    '#office-empty-desc',
    'Bấm "Bật văn phòng" để lên đèn. Đã tích hợp chế độ Giảm lag GPU thông minh và chống trượt chuột cho khung 3D.',
    'Bấm "Bật văn phòng" để khởi chạy. Đã tích hợp chế độ Giảm lag GPU và bộ ổn định chuột.'
  );

  setTxt('#acct-main-title', 'Quản lý tài khoản · Chuẩn Cockpit Tools', 'Quản lý tài khoản · Chuẩn Cockpit Tools');
  setTxt(
    '#acct-main-sub',
    'Theo dõi trực tiếp email xác thực, gói ULTRA / PRO / PLUS / FREE và lưới hạn mức 5h · tuần. Kích hoạt trực tiếp qua Cockpit Tools hoặc mở cửa sổ chạy song song.',
    'Theo dõi email xác thực, gói dịch vụ và hạn mức 5h · tuần chuẩn Cockpit Tools. Kích hoạt trực tiếp hoặc mở cửa sổ độc lập.'
  );
  setTxt('#ck-plat-all', 'Tất cả', 'Tất cả');
  setTxt('#ck-plat-ag', 'Antigravity (Gemini · Claude)', 'Antigravity (Gemini · Claude)');
  setTxt('#ck-plat-gpt', 'GPT · Codex', 'GPT · Codex');

  setBtnContent('#ck-btn-add-nick', 'plus', tx('Thêm hồ sơ', 'Thêm hồ sơ'));
  setBtnContent('#btn-refresh-models', 'refresh', tx('Làm mới', 'Làm mới'));
  setBtnContent('#ck-btn-open-cockpit', 'external', 'Cockpit Tools');
  setTxt('#opt-sort-quota', 'Theo tổng hạn mức', 'Theo tổng hạn mức');
  setTxt('#opt-sort-ready', 'Ưu tiên nick Sẵn sàng', 'Ưu tiên nick Sẵn sàng');
  setTxt('#opt-sort-recent', 'Mới chuyển gần đây', 'Mới chuyển gần đây');

  setTxt(
    '#dual-title',
    'Chạy Song Song 2 Hồ Sơ (Antigravity #1 + #2 · GPT · Codex #1 + #2)',
    'Đăng Nhập Song Song 2 Hồ Sơ Độc Lập'
  );
  setTxt(
    '#dual-sub',
    'Khởi tạo nhanh cửa sổ Antigravity độc lập thứ 2 (--user-data-dir), hồ sơ GPT · Codex cô lập thứ 2 (CODEX_HOME) hoặc Google Cloud ADC.',
    'Khởi tạo cửa sổ Antigravity phụ, hồ sơ GPT · Codex cô lập thứ 2 hoặc Google Cloud ADC.'
  );
  setTxt('#nick-create-title', '+ Thêm hồ sơ chạy song song (Cô lập 100%)', '+ Thêm hồ sơ chạy song song');
  setTxt('#nf-tab-agprofile', 'Cửa sổ Antigravity #2', 'Cửa sổ Antigravity #2');
  setTxt('#nf-tab-codex', 'Hồ sơ GPT · Codex #2', 'Hồ sơ GPT · Codex #2');
  setTxt('#nf-tab-adc', 'Google Cloud ADC', 'Google Cloud ADC');
  setTxt('#surface-title', 'Bề Mặt Thực Thi Gốc (AG Agent gốc · AG IDE · AG CLI · Codex & GitHub)', 'Bề Mặt Thực Thi Gốc (AG Agent · AG IDE · AG CLI · Codex & GitHub)');
  setTxt(
    '#surface-sub',
    'Kiểm tra trạng thái đăng nhập thực tế và mở trực tiếp từng môi trường gốc chỉ với 1 cú nhấp chuột.',
    'Kiểm tra trạng thái đăng nhập thực tế và khởi chạy nhanh từng bề mặt hệ thống.'
  );

  setTxt('#lbl-sec-goal', 'Mục tiêu chốt hạ', 'Mục tiêu công việc');
  setTxt('#lbl-sec-conv', 'Folder Conversations của Antigravity & Chọn Phiên Chat', 'Thư mục Conversations AG & Chọn Chat');
  setTxt('#lbl-proj-path', 'Đường dẫn (mặc định trỏ thẳng folder conversations hiện tại của Antigravity)', 'Đường dẫn thư mục conversations của Antigravity');
  setTxt('#d-mode-new', 'Tạo chat mới trong AG', 'Tạo cuộc trò chuyện mới');
  setTxt('#d-mode-existing', 'Chọn chat hiện có trong AG', 'Chọn cuộc trò chuyện sẵn có');
  setBtnContent('#d-refresh-convs', 'refresh', tx('Làm mới list chat', 'Làm mới danh sách'));
  setBtnContent('#d-open-ag', 'bolt', tx('AG Agent gốc', 'AG Agent gốc'));
  setBtnContent('#d-open-ide', 'code', 'AG IDE');
  setBtnContent('#d-open-cli', 'terminal', 'AG CLI');
  setBtnContent('#d-reset-ag-dir', 'folder', 'Folder AG');
  setBtnContent('#d-pick', 'folder', tx('Chọn folder', 'Chọn thư mục'));
  setBtnContent('#d-pick-conv-file', 'chat', tx('Chọn file chat', 'Chọn file chat'));
  setBtnContent('#d-add-agent', 'plus', tx('Thêm Agent', 'Thêm Agent'));
  setBtnContent('#d-close', 'close', tx('Đóng', 'Đóng'));
  setBtnContent('#d-copy', 'copy', 'Copy prompt');
  setBtnContent('#d-delete', 'trash', tx('Xoá kèo', 'Xoá'));
  setTxt('#lbl-sec-agents', 'Chia đội Agent theo Nick & Gói đăng ký (Ô vuông 1:1)', 'Phân công Agent theo Nick & Gói đăng ký');
  setTxt('#lbl-tile-scale', 'Cỡ ô vuông', 'Cỡ ô vuông');
  setTxt('#lbl-codex-check', 'Ghép nhánh xong nhờ GPT · Codex soi lại code', 'GPT · Codex review sau khi ghép nhánh');
  setTxt('#lbl-sec-chat', 'Diễn biến trong phiên Chat / Swarm đã gắn', 'Nội dung hội thoại / Swarm');
  setTxt('#d-save', 'Lưu nháp', 'Lưu');

  const searchEl = $('#ck-search');
  if (searchEl) {
    searchEl.placeholder = tx(
      'Tìm kiếm tài khoản (email, tên nick, ULTRA / PRO / PLUS / FREE)...',
      'Tìm kiếm tài khoản (email, tên hồ sơ, ULTRA / PRO / PLUS / FREE)...'
    );
  }

  syncOverlayBtn();
  syncOfficeLowLagBtn();
  if (S.office) syncOfficeMouseBtn();
  setNickFormMode(S.nickMode);
  syncAllViews();
  if (S.view === 'accounts') renderAccounts();
  if (S.current) fillDrawer();
}

function syncOverlayBtn() {
  const btn = $('#btn-overlay');
  if (!btn) return;
  const on = Boolean(S.overlay && S.overlay.enabled);
  const paused = Boolean(on && S.overlay && S.overlay.visible === false);
  btn.classList.toggle('overlay-on', on && !paused);
  setBtnContent(
    btn,
    'cursor',
    !on
      ? tx('Con trỏ Live: Tắt', 'Con trỏ Live: Tắt')
      : paused
      ? tx('Con trỏ Live: Ẩn', 'Con trỏ Live: Tạm ẩn')
      : tx('Con trỏ Live: Bật', 'Con trỏ Live: Bật')
  );
}

async function toggleLiveOverlay() {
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
        ? tx('Đã bật Con trỏ Agent xuyên thấu màn hình (Ctrl+Shift+O để ẩn/hiện)!', 'Đã bật lớp phủ con trỏ Agent trực tiếp (Ctrl+Shift+O để ẩn/hiện).')
        : tx('Đã tắt Con trỏ Agent xuyên thấu màn hình.', 'Đã tắt lớp phủ con trỏ Agent.')
    );
  } catch (e) {
    toast(e.message || 'Không bật được Con trỏ Live');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ---------- Nick Catalog & AG Conversations ---------- */
function applyNickCatalog(cat) {
  const rawNicks = Array.isArray(cat && cat.nicks) ? cat.nicks.filter((n) => !isLegacyRemovedNick(n)) : [];
  const availMap = new Map(
    (Array.isArray(cat && cat.availableNickModels) ? cat.availableNickModels : [])
      .filter((n) => !isLegacyRemovedNick(n))
      .map((n) => [n.id, n])
  );
  S.nicks = rawNicks.map((n) => {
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
  S.availableNickModels = S.nicks.filter((n) => isNickReady(n));
}

async function loadNickCatalog() {
  const fn = getBridgeFn('nickCatalog');
  if (!fn) return;
  try {
    const cat = await fn();
    if (cat && Array.isArray(cat.nicks)) {
      applyNickCatalog(cat);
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
      if (S.current) renderConvSelector();
      renderBoard();
    }
  } catch {
    // ignore
  }
}

/* ---------- Views & Smart Office 3D Polling ---------- */
function stopOfficePoll() {
  clearTimeout(S.timers.officePoll);
  S.timers.officePoll = null;
}

function scheduleOfficePoll() {
  stopOfficePoll();
  if (S.view !== 'office') return;
  S.timers.officePoll = setTimeout(async () => {
    if (S.view !== 'office') return;
    try {
      await enterOffice({ fromPoll: true });
    } catch {
      // ignore transient office poll error
    }
  }, 5000);
}

function view(name) {
  S.view = name;
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (name !== 'board') closeDrawer();
  if (name === 'accounts') renderAccounts();
  if (name === 'office') {
    enterOffice();
  } else {
    stopOfficePoll();
    const hideFn = getBridgeFn('officeHide');
    if (hideFn) hideFn();
  }
}

function syncOfficeMouseBtn() {
  const btn = $('#office-mouse-btn');
  if (!btn) return;
  const mode = (S.office && S.office.mouseMode) === 'fps' ? 'fps' : 'drag';
  setBtnContent(
    btn,
    'cursor',
    mode === 'fps'
      ? tx('Chuột: Khóa tâm FPS', 'Chuột: Khóa tâm (FPS)')
      : tx('Chuột: Kéo xoay mượt', 'Chuột: Kéo thả ổn định')
  );
}

function syncOfficeLowLagBtn() {
  const btn = $('#office-lowlag-btn');
  if (!btn) return;
  const lowLag = S.office && typeof S.office.lowLag === 'boolean' ? S.office.lowLag : S.officeLowLag;
  S.officeLowLag = Boolean(lowLag);
  btn.classList.toggle('overlay-on', S.officeLowLag);
  btn.classList.toggle('ghost', !S.officeLowLag);
  setBtnContent(
    btn,
    'bolt',
    S.officeLowLag ? tx('Giảm lag: Bật', 'Giảm lag: Bật') : tx('Giảm lag: Tắt', 'Giảm lag: Tắt')
  );
}

async function toggleOfficeLowLag() {
  const btn = $('#office-lowlag-btn');
  const current = S.office && typeof S.office.lowLag === 'boolean' ? S.office.lowLag : S.officeLowLag;
  const next = !current;
  if (btn) btn.disabled = true;
  try {
    const fn = getBridgeFn('officeSetLowLag');
    if (fn) {
      const r = await fn(next);
      const resolved = r && typeof r.lowLag === 'boolean' ? r.lowLag : next;
      S.officeLowLag = resolved;
      if (S.office) S.office.lowLag = resolved;
    } else {
      S.officeLowLag = next;
      if (S.office) S.office.lowLag = next;
    }
    try {
      localStorage.setItem('agy_office_lowlag', S.officeLowLag ? '1' : '0');
    } catch {
      // ignore
    }
    syncOfficeLowLagBtn();
    toast(
      S.officeLowLag
        ? tx('Đã bật Giảm lag Văn phòng 3D (DPI 1x, ~45 FPS, tự nghỉ GPU khi chuyển tab).', 'Đã bật chế độ giảm lag GPU cho Văn phòng 3D.')
        : tx('Đã tắt giới hạn Giảm lag — chạy tối đa độ phân giải gốc.', 'Đã tắt chế độ giảm lag GPU.')
    );
  } catch (e) {
    toast(e.message || 'Không đổi được chế độ Giảm lag');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function enterOffice({ fromPoll = false } = {}) {
  if (S.view !== 'office') {
    stopOfficePoll();
    return;
  }
  const statusFn = getBridgeFn('officeStatus');
  if (!statusFn) return;
  const st = await statusFn();
  if (S.view !== 'office') {
    stopOfficePoll();
    return;
  }
  if (typeof st.lowLag === 'boolean') S.officeLowLag = st.lowLag;
  S.office = st;
  $('#office-floor').textContent = `floor: ${st.floor}`;
  $('#office-floor').title = st.floor;
  const state = $('#office-state');
  state.textContent = !st.installed
    ? tx('chưa cài Office', 'chưa cài')
    : st.running
    ? `${tx('đang lên đèn', 'đang chạy')} · ${st.version}`
    : `${tx('đang tắt', 'đang dừng')} · ${st.version}`;
  state.classList.toggle('ok', st.running);
  setBtnContent(
    '#office-toggle',
    st.running ? 'close' : 'play',
    st.running
      ? st.startedByApp
        ? tx('Tắt văn phòng', 'Dừng văn phòng')
        : tx('Đang chạy ngoài', 'Chạy ngoài app')
      : tx('Bật văn phòng', 'Bật văn phòng')
  );
  $('#office-toggle').disabled = !st.installed || (st.running && !st.startedByApp);
  ['#office-reload', '#office-ext'].forEach((s) => ($(s).disabled = !st.running));
  $('#office-pw').disabled = !st.hasPassword;
  $('#office-log').textContent = (st.log || []).join('\n');
  $('#office-empty').hidden = st.running;
  syncOfficeMouseBtn();
  syncOfficeLowLagBtn();
  renderTopbarState();
  if (!fromPoll) {
    if (st.running && S.view === 'office' && $('#drawer-backdrop').hidden && $('#theme-pop').hidden) placeOffice();
    else {
      const hideFn = getBridgeFn('officeHide');
      if (hideFn) hideFn();
    }
  }
  scheduleOfficePoll();
}

function placeOffice() {
  const showFn = getBridgeFn('officeShow');
  if (!showFn) return;
  const r = $('#office-host').getBoundingClientRect();
  if (r.width > 0 && r.height > 0) showFn({ x: r.left, y: r.top, width: r.width, height: r.height });
}

async function toggleOffice() {
  const btn = $('#office-toggle');
  btn.disabled = true;
  try {
    if (S.office && S.office.running) {
      const r = await callBridge('officeStop');
      if (!r.ok) toast(r.error);
    } else {
      setBtnContent(btn, 'refresh', tx('Đang lên đèn...', 'Đang khởi động...'));
      await callBridge('officeStart');
      toast(tx('Văn phòng 3D đã lên sóng!', 'Đã bật văn phòng 3D'));
    }
  } catch (e) {
    toast(e.message);
  }
  await enterOffice();
}

async function toggleOfficeMouseMode() {
  const fn = getBridgeFn('officeSetMouseMode');
  if (!fn) return;
  const cur = (S.office && S.office.mouseMode) === 'fps' ? 'fps' : 'drag';
  const next = cur === 'fps' ? 'drag' : 'fps';
  try {
    const r = await fn(next);
    if (!S.office) S.office = {};
    S.office.mouseMode = (r && r.mouseMode) || next;
    syncOfficeMouseBtn();
    toast(
      S.office.mouseMode === 'drag'
        ? tx('Đã bật chế độ Kéo xoay mượt (chống quay vòng & chống trượt chuột).', 'Đã chuyển sang chế độ kéo thả ổn định.')
        : tx('Đã bật chế độ Khóa tâm FPS (bấm Esc để nhả chuột).', 'Đã chuyển sang chế độ khóa tâm FPS.')
    );
  } catch (e) {
    toast(e.message);
  }
}

/* ---------- Flexible Board & Interactive Queue (#view-board) ---------- */
function statusLabel(st) {
  if (st === 'running') return tx('Đang cày', 'Đang chạy');
  if (st === 'done') return tx('Đã chốt', 'Hoàn thành');
  return tx('Hàng đợi', 'Hàng đợi');
}

function setBoardStage(stage) {
  const valid = ['all', 'todo', 'running', 'done'];
  const next = valid.includes(stage) ? stage : 'all';
  S.boardStage = next;
  renderBoard();
}

function toggleColumnStage(st) {
  if (S.boardStage === st) {
    S.boardStage = 'all';
  } else {
    S.boardStage = st;
  }
  renderBoard();
}

function setBoardLayout(layout) {
  const valid = ['columns', 'grid', 'list'];
  const next = valid.includes(layout) ? layout : 'columns';
  S.boardLayout = next;
  if (next === 'columns' && S.boardStage !== 'all') {
    S.boardStage = 'all';
  }
  renderBoard();
}

function taskMatchesBoardSearch(task, qLower) {
  if (!qLower) return true;
  const agents = Array.isArray(task.agents) ? task.agents : [];
  const nickParts = agents.map((a) => {
    const n = findNick(a.nickId);
    if (!n) return `${a.nickId || ''} ${a.model || ''} ${a.name || ''}`;
    const v = cockpitNickView(n);
    return `${v.primaryTitle} ${v.email} ${v.planTier} ${a.model || ''} ${a.name || ''}`;
  });
  const hay = [task.title, task.goal, task.conversationId, ...nickParts].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(qLower);
}

function renderBoardStatsOnly() {
  const statsEl = $('#board-stats');
  if (!statsEl) return;
  const readyCount = readyViewsMatchingThreshold(S.readyMinPct).length;
  statsEl.textContent = `${S.tasks.length} ${tx('việc', 'việc')} · ${readyCount} ${tx('nick đạt ngưỡng', 'nick sẵn sàng')}`;
}

function updateStagePillContent(sel, labelText, countNum, isActive) {
  const btn = $(sel);
  if (!btn) return;
  btn.classList.toggle('active', isActive);
  btn.replaceChildren(
    h('span', {}, labelText),
    h('span', { class: 'stage-count' }, String(countNum))
  );
}

function taskHasNickIssue(task) {
  const agents = Array.isArray(task && task.agents) ? task.agents : [];
  for (const a of agents) {
    if (!a || !a.nickId) continue;
    const n = findNick(a.nickId);
    if (!n) return true;
    const v = cockpitNickView(n);
    if (v.readyState === 'needs_verification' || v.readyState === 'exhausted' || v.readyState === 'offline' || v.readyQuotaPct <= 0) {
      return true;
    }
  }
  return false;
}

function primaryNickBadgeForCard(task) {
  const agents = Array.isArray(task && task.agents) ? task.agents : [];
  const firstWithNick = agents.find((a) => a && a.nickId && findNick(a.nickId));
  if (!firstWithNick) return null;
  const v = cockpitNickView(findNick(firstWithNick.nickId));
  const shortIdentity = v.email ? v.email.split('@')[0] : v.primaryTitle;
  const pctState =
    v.readyState === 'needs_verification' || v.readyQuotaPct <= 0
      ? 'bad'
      : v.readyQuotaPct < 25
      ? 'warn'
      : '';
  const pctText =
    v.readyState === 'needs_verification'
      ? 'Xác minh'
      : v.readyState === 'offline'
      ? 'Offline'
      : `${v.readyQuotaPct}%`;

  return h(
    'span',
    {
      class: 'card-nick-summary',
      title: `${v.primaryTitle} · ${v.planTier || v.platformLabel} · ${pctText}`,
    },
    h('span', { class: 'card-nick-name' }, shortIdentity),
    v.planTier ? planBadgeEl(v.planTier) : null,
    h('span', { class: `card-nick-pct ${pctState}`.trim() }, pctText)
  );
}

function renderBoard() {
  renderBoardStatsOnly();

  const qLower = S.boardSearch.trim().toLowerCase();
  const visibleTasks = S.tasks.filter((t) => taskMatchesBoardSearch(t, qLower));
  const todoAll = visibleTasks.filter((t) => t.status === 'todo');
  const runningAll = visibleTasks.filter((t) => t.status === 'running');
  const doneAll = visibleTasks.filter((t) => t.status === 'done');

  updateStagePillContent('#stage-pill-all', tx('Tất cả (3 cột)', 'Tất cả (3 cột)'), visibleTasks.length, S.boardStage === 'all');
  updateStagePillContent('#stage-pill-todo', tx('Hàng đợi', 'Hàng đợi'), todoAll.length, S.boardStage === 'todo');
  updateStagePillContent('#stage-pill-running', tx('Đang cày', 'Đang chạy'), runningAll.length, S.boardStage === 'running');
  updateStagePillContent('#stage-pill-done', tx('Đã chốt', 'Hoàn thành'), doneAll.length, S.boardStage === 'done');

  document.querySelectorAll('[data-board-layout]').forEach((b) => {
    const isColumnsActive =
      b.dataset.boardLayout === 'columns' && S.boardLayout === 'columns' && S.boardStage === 'all';
    const isOtherActive = b.dataset.boardLayout !== 'columns' && S.boardLayout === b.dataset.boardLayout;
    b.classList.toggle('active', isColumnsActive || isOtherActive);
  });

  const canvas = $('#board-canvas');
  const isSingleStage = S.boardStage !== 'all';
  const isFlexibleCards = isSingleStage || S.boardLayout === 'grid' || S.boardLayout === 'list';

  if (canvas) {
    canvas.classList.toggle('is-single-stage', isSingleStage);
    canvas.classList.toggle('mode-columns', S.boardLayout === 'columns' && !isSingleStage);
    canvas.classList.toggle('mode-grid', S.boardLayout === 'grid');
    canvas.classList.toggle('mode-list', S.boardLayout === 'list');
  }

  const hintEl = $('#board-hint');
  if (hintEl) {
    if (S.boardStage === 'todo') {
      hintEl.textContent = tx(
        'Đang mở rộng Hàng đợi điều phối: đổi nhanh Nick sẵn sàng theo Gói ngay trên thẻ hoặc bấm "Đẩy thẳng Chat AG" để chạy tức thì.',
        'Chế độ Hàng đợi mở rộng: đổi nhanh tài khoản thực thi hoặc đẩy thẳng công việc vào khung chat Antigravity.'
      );
    } else if (isSingleStage) {
      hintEl.textContent = tx(
        `Đang phóng rộng khoang "${statusLabel(S.boardStage)}" — bấm lại tiêu đề cột hoặc "Tất cả (3 cột)" để thu về 3 khoang.`,
        `Đang phóng rộng "${statusLabel(S.boardStage)}" — bấm lại tiêu đề cột để thu về chế độ 3 cột.`
      );
    } else {
      hintEl.textContent = tx(
        'Bấm vào tab hoặc tiêu đề cột "Hàng đợi" để bung rộng thanh điều phối nhanh (đổi Nick tại chỗ, Đẩy thẳng Chat AG).',
        'Bấm tiêu đề cột "Hàng đợi" để mở chế độ điều phối trực tiếp trên từng thẻ.'
      );
    }
  }

  const byStatus = { todo: todoAll, running: runningAll, done: doneAll };
  document.querySelectorAll('.col').forEach((col) => {
    const st = col.dataset.status;
    const shouldShow = S.boardStage === 'all' || S.boardStage === st;
    col.hidden = !shouldShow;
    col.classList.toggle('is-focused-col', isSingleStage && S.boardStage === st);

    const items = byStatus[st] || [];
    col.querySelector('.count').textContent = String(items.length);
    const hintBadge = col.querySelector('[data-col-hint]');
    if (hintBadge) {
      hintBadge.textContent =
        isSingleStage && S.boardStage === st ? tx('Thu về 3 cột', 'Thu về 3 cột') : tx('Phóng rộng', 'Phóng rộng');
    }

    const body = col.querySelector('.col-body');
    body.classList.toggle('is-flexible-body', isFlexibleCards);
    const emptyMsg = qLower
      ? tx('Không có việc nào khớp từ khoá lọc.', 'Không tìm thấy công việc phù hợp.')
      : st === 'todo'
      ? tx('Hàng đợi đang trống. Bấm "Lên kèo mới" góc trên để tạo việc mới.', 'Chưa có công việc nào trong Hàng đợi.')
      : st === 'running'
      ? tx('Chưa có đội Agent nào đang chạy.', 'Chưa có công việc đang chạy.')
      : tx('Chưa chốt xong việc nào.', 'Chưa có công việc hoàn thành.');

    body.replaceChildren(
      ...(items.length
        ? items.map((t) => (isFlexibleCards ? expandedTaskCard(t) : compactTaskCard(t)))
        : [h('div', { class: 'empty-col' }, emptyMsg)])
    );
  });
}

function compactTaskCard(t) {
  const agentsList = Array.isArray(t.agents) ? t.agents : [];
  const hasAlert = taskHasNickIssue(t);
  const provDots = agentsList.slice(0, 5).map((agItem) => {
    const pKey = agentProviderAttr(agItem);
    const dot = h('span', {
      class: 'prov-dot',
      'data-provider': pKey,
      title: NICK_PROVIDER_LABEL[pKey] || pKey,
    });
    dot.style.setProperty('--c', providerCssVar(pKey));
    return dot;
  });
  const provWrap = provDots.length ? h('span', { class: 'card-providers', 'aria-hidden': 'true' }, ...provDots) : null;
  const nickPill = primaryNickBadgeForCard(t);

  const activateCard = () => {
    if (S.current && S.current.id === t.id && !$('#drawer-backdrop').hidden) return;
    if (!confirmDiscardIfDirty()) return;
    openDrawer(t.id);
  };
  const titleText = t.title || tx('Việc chưa đặt tên', '(chưa đặt tên)');

  return h(
    'div',
    {
      class: `card ${S.current && S.current.id === t.id ? 'selected' : ''} ${hasAlert ? 'has-nick-alert' : ''}`.trim(),
      tabindex: '0',
      role: 'button',
      'data-task-id': t.id || '',
      'aria-label': `${titleText} — ${statusLabel(t.status)}`,
      onclick: activateCard,
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activateCard();
        }
      },
    },
    h(
      'div',
      { class: 'card-top' },
      h(
        'span',
        { class: 'row' },
        h('span', { class: 'card-status-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'card-tag' }, statusLabel(t.status)),
        hasAlert ? badge(tx('0% / Xác minh', 'Kiểm tra nick'), 'bad') : null
      ),
      h('span', { class: 'card-time' }, fmtTime(t.updatedAt))
    ),
    h('div', { class: 'card-title' }, titleText),
    h(
      'div',
      { class: 'card-foot' },
      h(
        'div',
        { class: 'card-foot-left' },
        provWrap,
        h('span', {}, `${agentsList.length} agent`),
        nickPill
      ),
      h('span', { class: 'card-open-hint' }, tx('Chi tiết', 'Chi tiết'))
    )
  );
}

async function quickChangeAgentNickOnBoard(taskId, agentIdx, nextNickId) {
  const found = S.tasks.find((x) => x.id === taskId);
  if (!found || !Array.isArray(found.agents) || !found.agents[agentIdx]) return;
  const copy = JSON.parse(JSON.stringify(found));
  const targetAgent = copy.agents[agentIdx];
  targetAgent.nickId = nextNickId || null;
  const nextNick = findNick(nextNickId);
  const avail = nickAvailableModels(nextNick);
  if (!targetAgent.model || !avail.some((m) => m.id === targetAgent.model)) {
    targetAgent.model = defaultModelForNick(nextNickId);
  }
  try {
    const saved = await callBridge('saveTask', copy);
    await loadTasks();
    if (S.current && S.current.id === saved.id && !S.dirty) {
      applySavedToCurrent(saved);
      fillDrawer();
    }
    const nv = nextNick ? cockpitNickView(nextNick) : null;
    toast(
      nv
        ? tx(`Đã gán sang ${nv.primaryTitle} (${nv.planTier || nv.platformLabel}) · Model: ${displayName(targetAgent.model, nextNick)}`, `Đã đổi sang ${nv.primaryTitle}`)
        : tx('Đã cập nhật Nick trên thẻ việc.', 'Đã cập nhật tài khoản.')
    );
  } catch (e) {
    toast(e.message || 'Không cập nhật được Nick');
  }
}

async function quickSetTaskStatusOnBoard(task, nextStatus, btn) {
  if (!task || !task.id) return;
  if (btn) btn.disabled = true;
  try {
    const copy = JSON.parse(JSON.stringify(task));
    copy.status = nextStatus;
    const saved = await callBridge('saveTask', copy);
    await loadTasks();
    if (S.current && S.current.id === saved.id && !S.dirty) {
      applySavedToCurrent(saved);
      fillDrawer();
    }
    toast(tx(`Đã chuyển sang "${statusLabel(nextStatus)}".`, `Đã chuyển trạng thái sang "${statusLabel(nextStatus)}".`));
  } catch (e) {
    toast(e.message || 'Không đổi được trạng thái');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function quickCopyTaskPromptOnBoard(task, btn) {
  if (!task) return;
  if (btn) btn.disabled = true;
  try {
    const promptText = await callBridge('taskPrompt', task);
    await writeClipboardReliable(promptText);
    toast(tx('Đã copy prompt điều phối vào clipboard!', 'Đã sao chép prompt vào clipboard.'));
  } catch (e) {
    toast(e.message || 'Không copy được prompt');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function performAgDispatch(savedTask) {
  const agDispatchFn = getBridgeFn('agDispatchChat');
  if (agDispatchFn) {
    const r = await agDispatchFn(savedTask);
    if (r && r.pushed) {
      S.ag.connected = true;
      updateConnLabel();
    } else if (r && r.prompt) {
      await writeClipboardReliable(r.prompt).catch(() => {});
    }
    return r;
  }

  const prepFn = getBridgeFn('prepareDispatch');
  const prep = prepFn ? await prepFn(savedTask) : { prompt: await callBridge('taskPrompt', savedTask) };
  const text = prep && typeof prep.prompt === 'string' ? prep.prompt : String(prep || '');
  const runningTask = JSON.parse(JSON.stringify(savedTask));
  const wantsNewChat = runningTask.chatMode !== 'existing' && !runningTask.conversationId;

  let pushed = false;
  let errorMsg = null;
  if (wantsNewChat && S.ag.connected) {
    try {
      const r = await callBridge('agCreate', {
        title: `Việc: ${runningTask.title}`,
        model: 'gemini-4-hydrogen-high',
        prompt: text,
      });
      runningTask.conversationId = r.id;
      runningTask.chatMode = 'existing';
      pushed = true;
    } catch (err) {
      errorMsg = err.message;
      await writeClipboardReliable(text);
    }
  } else {
    await writeClipboardReliable(text);
  }
  runningTask.status = 'running';
  const updated = await callBridge('saveTask', runningTask);
  return {
    ok: true,
    pushed,
    mode: pushed ? 'new' : 'clipboard',
    conversationId: updated.conversationId || null,
    prompt: text,
    error: errorMsg,
    task: updated,
  };
}

async function quickDispatchTaskOnBoard(task, btn) {
  if (!task || S.dispatching) return;
  S.dispatching = true;
  if (btn) btn.disabled = true;
  try {
    const prepared = JSON.parse(JSON.stringify(task));
    ensureAgentNickDefaults(prepared);
    const v = await callBridge('validateTask', prepared);
    if (v && !v.ok) {
      toast((v.errors && v.errors[0]) || tx('Kiểm tra lại Nick / Mục tiêu của việc này trước khi đẩy.', 'Thông tin việc chưa hợp lệ.'));
      openDrawer(task.id);
      return;
    }
    const saved = await callBridge('saveTask', prepared);
    const res = await performAgDispatch(saved);
    const winPlan = planTaskAgWindows(saved);
    const hasSecWin = Boolean((res && res.hasSecondaryWindow) || winPlan.secondaryAgNicks.length > 0);
    await loadNickCatalog();
    await loadTasks();
    await loadAgConversations(saved.project);
    syncAllViews();

    if (res && res.pushed) {
      if (hasSecWin) {
        toast(
          tx(
            'Đã đẩy Acc #1 vào Chat AG chính! Bấm "Copy riêng AG #2" & mở cửa sổ riêng cho Acc #2 để chạy song song.',
            'Đã gửi Acc #1 vào Chat AG chính. Hãy mở cửa sổ riêng và bấm Copy riêng AG #2 cho tài khoản phụ.'
          )
        );
      } else {
        toast(
          res.mode === 'existing'
            ? tx(`Đã đẩy thẳng prompt vào phiên chat AG hiện có (${String(res.conversationId || '').slice(0, 8)})!`, 'Đã gửi thẳng prompt vào cuộc trò chuyện Antigravity hiện có.')
            : tx('Đã kích hoạt & đẩy thẳng cuộc chat mới vào Antigravity!', 'Đã đẩy thẳng công việc vào cuộc trò chuyện mới trong Antigravity.')
        );
      }
    } else if (!winPlan.acc1 && winPlan.secondaryAgNicks.length > 0) {
      toast(
        tx(
          'Việc dùng cửa sổ Antigravity cô lập — đã copy sẵn prompt, hãy mở cửa sổ riêng & bấm "Copy riêng AG #2" để dán chạy!',
          'Công việc gắn cửa sổ Antigravity cô lập — hãy mở cửa sổ riêng và dán prompt để chạy.'
        )
      );
    } else {
      toast(
        tx(
          'Antigravity chưa mở kết nối trực tiếp — đã copy sẵn prompt vào clipboard và chuyển sang Đang cày.',
          'Đã sao chép prompt vào clipboard và chuyển công việc sang trạng thái Đang chạy.'
        )
      );
    }
  } catch (e) {
    toast(e.message || 'Không đẩy được việc vào Chat AG');
  } finally {
    S.dispatching = false;
    if (btn) btn.disabled = false;
  }
}

function buildInlineQueueNickSelect(agent, taskId, agentIdx) {
  const allViews = S.nicks.map(cockpitNickView);
  const readyViews = allViews.filter((v) => v.canAssignTask);
  const sel = h('select', {
    class: 'q-nick-select',
    'aria-label': 'Đổi nhanh Nick sẵn sàng cho Agent',
    onclick: (e) => e.stopPropagation(),
    onchange: (e) => {
      e.stopPropagation();
      quickChangeAgentNickOnBoard(taskId, agentIdx, e.target.value);
    },
  });

  sel.append(h('option', { value: '' }, tx('— Chọn Nick sẵn sàng —', '— Chọn tài khoản —')));
  readyViews.forEach((v) => {
    const tierPart = v.planTier ? ` · ${v.planTier}` : '';
    sel.append(h('option', { value: v.nick.id }, `${v.primaryTitle}${tierPart} · ${v.readyQuotaPct}%`));
  });

  if (agent.nickId && !readyViews.some((v) => v.nick.id === agent.nickId)) {
    const curNick = findNick(agent.nickId);
    const cv = curNick ? cockpitNickView(curNick) : null;
    const warnLbl = cv
      ? `[${cv.readyState === 'needs_verification' ? 'Cần xác minh' : 'Hết lượt 0%'}] ${cv.primaryTitle}`
      : `[Cần kiểm tra] ${agent.nickId}`;
    sel.append(h('option', { value: agent.nickId }, warnLbl));
  }
  sel.value = agent.nickId || '';
  return sel;
}

function expandedTaskCard(t) {
  const agentsList = Array.isArray(t.agents) ? t.agents : [];
  const hasAlert = taskHasNickIssue(t);
  const dualInfo = analyzeTaskGoogleAccounts(t);
  const hasSecondaryAg = dualInfo.hasDualGoogle || dualInfo.secondaryAgNicks.length > 0;
  const titleText = t.title || tx('Việc chưa đặt tên', '(chưa đặt tên)');
  const convMatch = t.conversationId ? S.agConvs.find((c) => c.convId === t.conversationId) : null;
  const chatTargetLabel = t.conversationId
    ? `Chat hiện có: ${convMatch ? convMatch.title : t.conversationId.slice(0, 8)}`
    : tx('Chat mới trong AG', 'Tạo chat mới AG');

  const openThisTask = (e) => {
    if (e) e.stopPropagation();
    if (!confirmDiscardIfDirty()) return;
    openDrawer(t.id);
  };

  const agentRows = agentsList.map((a, idx) => {
    const nick = findNick(a.nickId);
    const nv = nick ? cockpitNickView(nick) : null;
    const pKey = agentProviderAttr(a);
    const dot = h('span', { class: 'prov-dot', 'data-provider': pKey, 'aria-hidden': 'true' });
    dot.style.setProperty('--c', providerCssVar(pKey));
    const handleText = `@${a.name || `${providerOf(a.model || '') || 'agent'}-${idx + 1}`}`;
    const modelLabel = a.model ? displayName(a.model, nick) : tx('Chưa chọn model', 'Chưa chọn model');
    const emailLabel = nv ? nv.email || nv.primaryTitle : tx('Chưa gán email nick', 'Chưa gán nick');

    let pctState = '';
    let pctText = '—';
    if (nv) {
      if (nv.readyState === 'needs_verification') {
        pctState = 'bad';
        pctText = 'Xác minh';
      } else if (nv.readyQuotaPct <= 0 || nv.readyState === 'exhausted') {
        pctState = 'bad';
        pctText = '0%';
      } else if (nv.readyQuotaPct < 25) {
        pctState = 'warn';
        pctText = `${nv.readyQuotaPct}%`;
      } else {
        pctText = `${nv.readyQuotaPct}%`;
      }
    } else {
      pctState = 'bad';
      pctText = 'Chưa gán';
    }

    return h(
      'div',
      { class: 'q-agent-row' },
      h(
        'div',
        { class: 'q-agent-ident' },
        dot,
        h('span', { class: 'q-agent-handle' }, handleText),
        h('span', { class: 'q-agent-email', title: emailLabel }, emailLabel),
        h('span', { class: 'q-agent-model', title: modelLabel }, modelLabel)
      ),
      h(
        'div',
        { class: 'q-agent-controls' },
        nv && nv.planTier ? planBadgeEl(nv.planTier) : null,
        buildInlineQueueNickSelect(a, t.id, idx),
        h('span', { class: `q-agent-pct ${pctState}`.trim() }, pctText)
      )
    );
  });

  const dispatchBtn = h('button', { type: 'button', class: 'btn primary small q-dispatch-cta' });
  setBtnContent(dispatchBtn, 'bolt', tx('Đẩy thẳng Chat AG', 'Đẩy thẳng Chat AG'));
  dispatchBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    quickDispatchTaskOnBoard(t, dispatchBtn);
  });

  let copyAg2CardBtn = null;
  let openAg2CardBtn = null;
  if (hasSecondaryAg) {
    const sec0 = dualInfo.secondaryAgNicks[0] || null;
    const secLabel = sec0 ? cockpitNickView(sec0).primaryTitle : 'AG #2';
    copyAg2CardBtn = h('button', {
      type: 'button',
      class: 'btn small q-ag2-btn',
      title: tx(
        `Copy phần prompt dành riêng cho cửa sổ Google phụ (${secLabel})`,
        `Copy prompt riêng cho cửa sổ Google phụ (${secLabel})`
      ),
    });
    setBtnContent(copyAg2CardBtn, 'copy', 'Copy riêng AG #2');
    copyAg2CardBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      copySecondaryAgPromptForTask(t, null, copyAg2CardBtn);
    });

    if (sec0) {
      openAg2CardBtn = h('button', {
        type: 'button',
        class: 'btn ghost small',
        title: tx(`Mở cửa sổ riêng cho ${secLabel}`, `Mở cửa sổ riêng ${secLabel}`),
      });
      setBtnContent(openAg2CardBtn, 'external', tx('Mở AG #2', 'Mở AG #2'));
      openAg2CardBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleOpenNick(sec0, openAg2CardBtn);
      });
    }
  }

  const copyBtn = h('button', { type: 'button', class: 'btn small' });
  setBtnContent(copyBtn, 'copy', 'Copy prompt');
  copyBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    quickCopyTaskPromptOnBoard(t, copyBtn);
  });

  const editBtn = h('button', { type: 'button', class: 'btn small' });
  setBtnContent(editBtn, 'sliders', tx('Sửa chi tiết', 'Sửa chi tiết'));
  editBtn.addEventListener('click', openThisTask);

  const nextStatus = t.status === 'todo' ? 'running' : t.status === 'running' ? 'done' : 'todo';
  const nextStatusText =
    t.status === 'todo'
      ? tx('Sang Đang cày', 'Chuyển Đang chạy')
      : t.status === 'running'
      ? tx('Chốt xong', 'Đánh dấu xong')
      : tx('Về Hàng đợi', 'Về Hàng đợi');
  const statusBtn = h('button', { type: 'button', class: 'btn ghost small' });
  setBtnContent(statusBtn, t.status === 'running' ? 'check' : 'refresh', nextStatusText);
  statusBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    quickSetTaskStatusOnBoard(t, nextStatus, statusBtn);
  });

  return h(
    'div',
    {
      class: `card card-expanded ${S.current && S.current.id === t.id ? 'selected' : ''} ${hasAlert ? 'has-nick-alert' : ''}`.trim(),
      'data-task-id': t.id || '',
    },
    h(
      'div',
      { class: 'q-card-tier-top' },
      h(
        'div',
        { class: 'card-top' },
        h(
          'span',
          { class: 'row wrap-row' },
          h('span', { class: 'card-status-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'card-tag' }, statusLabel(t.status)),
          h('span', { class: 'q-chat-pill', title: chatTargetLabel }, chatTargetLabel),
          dualInfo.hasDualGoogle
            ? h('span', { class: 'q-dual-pill' }, tx('Ghép 2 nick Google', '2 tài khoản Google'))
            : null
        ),
        h('span', { class: 'card-time' }, fmtTime(t.updatedAt))
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'card-title card-title-btn',
          onclick: openThisTask,
        },
        titleText
      ),
      h(
        'div',
        { class: 'card-goal-preview' },
        t.goal || tx('Chưa nhập mục tiêu chi tiết — bấm "Sửa chi tiết" để bổ sung yêu cầu đầu ra.', 'Chưa có mô tả mục tiêu chi tiết.')
      ),
      hasAlert
        ? h(
            'div',
            { class: 'card-alert-bar' },
            iconSvg('alert'),
            h(
              'span',
              {},
              tx(
                'Có Agent đang gắn vào Nick hết lượt 0% hoặc Cần xác minh — đổi nhanh Nick sẵn sàng bên dưới trước khi đẩy!',
                'Có Agent gắn với tài khoản hết hạn mức 0% hoặc cần xác minh — hãy chọn tài khoản sẵn sàng bên dưới.'
              )
            )
          )
        : null,
      agentRows.length
        ? h('div', { class: 'q-agents-list' }, ...agentRows)
        : h('div', { class: 'muted small' }, tx('Chưa cấu hình Agent cho việc này.', 'Chưa có Agent nào.'))
    ),
    h(
      'div',
      { class: 'q-actions' },
      h('div', { class: 'q-actions-left' }, dispatchBtn, copyAg2CardBtn, openAg2CardBtn, copyBtn),
      h('div', { class: 'q-actions-right' }, editBtn, statusBtn)
    )
  );
}

function initBoardControls() {
  document.querySelectorAll('[data-board-stage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetStage = btn.dataset.boardStage || 'all';
      if (targetStage !== 'all' && S.boardStage === targetStage) {
        setBoardStage('all');
      } else {
        setBoardStage(targetStage);
      }
    });
  });

  document.querySelectorAll('[data-board-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setBoardLayout(btn.dataset.boardLayout || 'columns');
    });
  });

  document.querySelectorAll('[data-col-toggle]').forEach((head) => {
    const st = head.dataset.colToggle;
    head.addEventListener('click', () => toggleColumnStage(st));
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleColumnStage(st);
      }
    });
  });

  const searchInput = $('#board-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      S.boardSearch = e.target.value || '';
      renderBoard();
    });
  }
}

/* ---------- Resizable Task Modal (#drawer) ---------- */
function setDirty(flag) {
  const next = Boolean(flag);
  if (next) S.editRev += 1;
  S.dirty = next;
  const pill = $('#d-dirty');
  if (pill) pill.hidden = !S.dirty;
}

function confirmDiscardIfDirty() {
  if (!S.current || !S.dirty) return true;
  return window.confirm(
    tx(
      'Việc này đang sửa dở chưa lưu. Đóng luôn và bỏ phần vừa sửa?',
      'Việc này có thay đổi chưa lưu. Đóng và bỏ thay đổi?'
    )
  );
}

function resetDeleteConfirm() {
  S.confirmDeleteId = null;
  clearTimeout(S.timers.deleteConfirm);
  const btn = $('#d-delete');
  if (btn) {
    setBtnContent(btn, 'trash', tx('Xoá kèo', 'Xoá'));
    btn.classList.remove('confirming');
  }
}

function blankTask(initialNickId = '') {
  const firstNick = initialNickId || defaultFirstNickId();
  const firstModel = defaultModelForNick(firstNick);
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
  };
}

function ensureAgentNickDefaults(task) {
  if (!task || !Array.isArray(task.agents)) return;
  task.agents.forEach((a) => {
    if (a.nickId && !findNick(a.nickId) && isLegacyRemovedNick({ id: a.nickId })) {
      a.nickId = '';
    }
    if (a.model && isLegacyRemovedModel({ id: a.model })) {
      a.model = '';
    }
    if (!a.nickId && a.model) {
      a.nickId = bestNickForModel(a.model) || defaultFirstNickId();
    } else if (!a.nickId && !a.model) {
      a.nickId = defaultFirstNickId();
    }
    if (a.nickId) {
      const nick = findNick(a.nickId);
      const { avail, exhausted } = modelsForNickByTier(nick);
      const belongsToNick = avail.some((m) => m.id === a.model) || exhausted.some((m) => m.id === a.model);
      if (!a.model || !belongsToNick || (!task.id && !avail.some((m) => m.id === a.model))) {
        a.model = defaultModelForNick(a.nickId);
      }
    }
  });
}

function applySavedToCurrent(saved) {
  if (!S.current || !saved) return;
  S.current.id = saved.id;
  S.current.title = saved.title || '';
  S.current.project = saved.project || S.ag.conversationsDir || '';
  S.current.goal = saved.goal || '';
  S.current.codexReview = saved.codexReview !== false;
  S.current.status = saved.status || 'todo';
  S.current.conversationId = saved.conversationId || null;
  S.current.chatMode = saved.chatMode || (saved.conversationId ? 'existing' : 'new');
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

function availSummaryText() {
  const readyViews = readyViewsMatchingThreshold(S.readyMinPct);
  if (S.nicks.length) {
    let pairs = 0;
    readyViews.forEach((v) => {
      pairs += v.availModels.length;
    });
    return tx(
      `${readyViews.length} nick đạt ngưỡng · ${pairs} model sẵn sàng`,
      `${readyViews.length} nick sẵn sàng · ${pairs} model còn lượt`
    );
  }
  return `${S.available.length} model`;
}

function openDrawer(id, opts = {}) {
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
  loadAgConversations(S.current.project);
  renderBoard();
  const titleInput = $('#d-title');
  if (titleInput) titleInput.focus({ preventScroll: true });
}

function openTaskWithNick(nickId) {
  const nick = findNick(nickId);
  if (!nick) return;
  if (!$('#drawer-backdrop').hidden && !confirmDiscardIfDirty()) return;
  const hideFn = getBridgeFn('officeHide');
  if (hideFn) hideFn();
  view('board');
  openDrawer(null, { initialNickId: nick.id });
  const v = cockpitNickView(nick);
  toast(tx(`Đã mở Việc mới với nick ${v.primaryTitle} (${v.planTier || v.platformLabel})`, `Đã chọn sẵn tài khoản ${v.primaryTitle}`));
}

function closeDrawer() {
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
  renderBoard();
  if (S.view === 'office' && S.office && S.office.running && $('#theme-pop').hidden) placeOffice();
  if (wasOpen) {
    let target = null;
    if (isElementVisible(lastDrawerTrigger) && !lastDrawerTrigger.disabled) {
      target = lastDrawerTrigger;
    } else if (lastDrawerTriggerTaskId) {
      const cardMatch = Array.from(document.querySelectorAll('.card[data-task-id]')).find(
        (c) => c.dataset.taskId === lastDrawerTriggerTaskId
      );
      if (isElementVisible(cardMatch)) target = cardMatch;
    } else if (lastDrawerTriggerId) {
      const byId = document.getElementById(lastDrawerTriggerId);
      if (isElementVisible(byId) && !byId.disabled) target = byId;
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

function renderConvSelector() {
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
        ? tx('— Chọn một phiên chat hiện có trong Antigravity —', '— Chọn cuộc trò chuyện hiện có —')
        : tx('— Chưa thấy file chat nào trong folder conversations —', '— Chưa có cuộc trò chuyện nào —')
    )
  );

  convs.forEach((c) => {
    const prefix = c.isSwarm ? '[Swarm] ' : c.isSubagent ? '[Worker] ' : '';
    const label = `${prefix}${c.title} · ${fmtTime(c.updatedAt)} · (${c.convId.slice(0, 8)})`;
    options.push(h('option', { value: c.convId }, label));
  });

  if (t.conversationId && !convs.some((c) => c.convId === t.conversationId)) {
    options.push(h('option', { value: t.conversationId }, `Chat đã gắn (${t.conversationId})`));
  }

  sel.replaceChildren(...options);
  sel.value = t.conversationId || '';

  const hint = $('#d-conv-hint');
  if (hint) {
    if (isExisting && t.conversationId) {
      hint.textContent = S.ag.connected
        ? tx(
            `Đang gắn phiên chat AG (${t.conversationId.slice(0, 8)}): bấm "Chốt giao việc · Đẩy thẳng Chat AG" để bơm thẳng lệnh vào đúng cuộc chat này!`,
            `Đã chọn cuộc trò chuyện (${t.conversationId.slice(0, 8)}): bấm Giao việc để gửi thẳng prompt vào phiên chat hiện có.`
          )
        : tx(
            `Đang gắn phiên chat AG (${t.conversationId.slice(0, 8)}). Bấm Copy prompt hoặc mở Antigravity để đẩy trực tiếp.`,
            `Đã chọn cuộc trò chuyện (${t.conversationId.slice(0, 8)}).`
          );
    } else if (isExisting) {
      hint.textContent = tx(
        'Chọn một phiên chat hiện có từ danh sách trên để đẩy thẳng lệnh vào phiên đó.',
        'Chọn một cuộc trò chuyện hiện có từ danh sách trên.'
      );
    } else {
      hint.textContent = S.ag.connected
        ? tx(
            'Chế độ Tạo chat mới: bấm "Chốt giao việc · Đẩy thẳng Chat AG" sẽ tự tạo cuộc chat mới và đẩy prompt chạy ngay trong Antigravity!',
            'Chế độ tạo chat mới: bấm Giao việc để tự mở cuộc trò chuyện mới và gửi prompt vào Antigravity.'
          )
        : tx(
            'Chế độ Tạo chat mới: nếu Antigravity đang mở, app sẽ tự dò Daemon để đẩy thẳng; ngược lại sẽ copy sẵn vào clipboard.',
            'Chế độ tạo chat mới: tự động kết nối Antigravity Daemon hoặc sao chép prompt vào clipboard.'
          );
    }
  }
}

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
  return result;
}

function analyzeTaskGoogleAccounts(task) {
  return planTaskAgWindows(task);
}

function agProfileNicksInTask(task) {
  return planTaskAgWindows(task).secondaryAgNicks;
}

function renderDualAgNotice() {
  const noticeEl = $('#d-dual-ag-notice');
  if (!noticeEl) return;
  if (!S.current) {
    noticeEl.hidden = true;
    noticeEl.replaceChildren();
    return;
  }

  const info = planTaskAgWindows(S.current);
  if (info.hasDualGoogle && info.acc1 && info.secondaryAgNicks.length > 0) {
    const v1 = cockpitNickView(info.acc1);
    const sec0 = info.secondaryAgNicks[0];
    const v2 = cockpitNickView(sec0);
    const extraSuffix = info.secondaryAgNicks.length > 1 ? ` (+${info.secondaryAgNicks.length - 1} nick phụ)` : '';
    const acc1SwitchHint = info.acc1.isCurrent
      ? tx('đẩy thẳng vào Chat AG chính', 'đẩy thẳng vào Chat AG chính')
      : tx('tự kích hoạt qua Cockpit & đẩy thẳng vào Chat AG chính', 'tự kích hoạt & đẩy thẳng vào Chat AG chính');

    const openSecBtn = h('button', {
      type: 'button',
      class: 'btn small',
      title: tx(`Mở ngay cửa sổ độc lập cho ${v2.primaryTitle}`, `Mở cửa sổ riêng cho ${v2.primaryTitle}`),
    });
    setBtnContent(openSecBtn, 'external', tx('Mở cửa sổ riêng', 'Mở cửa sổ riêng'));
    openSecBtn.addEventListener('click', () => handleOpenNick(sec0, openSecBtn));

    const copySecBtn = h('button', {
      type: 'button',
      class: 'btn small q-ag2-btn',
      title: tx(`Copy phần prompt dành riêng cho ${v2.primaryTitle}`, `Copy prompt riêng cho ${v2.primaryTitle}`),
    });
    setBtnContent(copySecBtn, 'copy', 'Copy riêng AG #2');
    copySecBtn.addEventListener('click', () => copySecondaryAgPrompt(sec0.id));

    noticeEl.className = 'dual-ag-notice is-dual';
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      h(
        'div',
        { class: 'dual-ag-notice-body' },
        iconSvg('window', 'dual-ag-ic', 15),
        h(
          'div',
          { class: 'dual-ag-text' },
          h('strong', {}, tx('Đang ghép 2 tài khoản Google khác nhau: ', 'Đang ghép 2 tài khoản Google: ')),
          tx(
            `${v1.primaryTitle} (Acc #1) sẽ ${acc1SwitchHint}; ${v2.primaryTitle}${extraSuffix} (Acc #2) chạy độc lập trên cửa sổ riêng (bấm Mở cửa sổ riêng & Copy riêng AG #2).`,
            `${v1.primaryTitle} (Acc #1) ${acc1SwitchHint}; ${v2.primaryTitle}${extraSuffix} (Acc #2) chạy trên cửa sổ riêng.`
          )
        )
      ),
      h('div', { class: 'dual-ag-actions' }, openSecBtn, copySecBtn)
    );
    return;
  }

  if (!info.acc1 && info.secondaryAgNicks.length > 0) {
    const sec0 = info.secondaryAgNicks[0];
    const v2 = cockpitNickView(sec0);
    const extraSuffix = info.secondaryAgNicks.length > 1 ? ` (+${info.secondaryAgNicks.length - 1} cửa sổ phụ)` : '';
    const openSecBtn = h('button', {
      type: 'button',
      class: 'btn small',
      title: tx(`Mở ngay cửa sổ độc lập cho ${v2.primaryTitle}`, `Mở cửa sổ riêng cho ${v2.primaryTitle}`),
    });
    setBtnContent(openSecBtn, 'external', tx('Mở cửa sổ riêng', 'Mở cửa sổ riêng'));
    openSecBtn.addEventListener('click', () => handleOpenNick(sec0, openSecBtn));

    const copySecBtn = h('button', {
      type: 'button',
      class: 'btn small q-ag2-btn',
      title: tx('Copy prompt riêng cho cửa sổ Antigravity độc lập', 'Copy prompt riêng cho cửa sổ độc lập'),
    });
    setBtnContent(copySecBtn, 'copy', 'Copy riêng AG #2');
    copySecBtn.addEventListener('click', () =>
      copySecondaryAgPrompt(info.secondaryAgNicks.length === 1 ? sec0.id : null)
    );

    noticeEl.className = 'dual-ag-notice is-dual';
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      h(
        'div',
        { class: 'dual-ag-notice-body' },
        iconSvg('window', 'dual-ag-ic', 15),
        h(
          'div',
          { class: 'dual-ag-text' },
          h('strong', {}, `${v2.primaryTitle}${extraSuffix}: `),
          tx(
            'Hồ sơ cửa sổ Antigravity cô lập (--user-data-dir riêng, không chuyển qua phiên chính) — bấm Mở cửa sổ riêng & Copy riêng AG #2 để chạy.',
            'Hồ sơ chạy trên cửa sổ Antigravity độc lập — bấm Mở cửa sổ riêng và Copy riêng AG #2.'
          )
        )
      ),
      h('div', { class: 'dual-ag-actions' }, openSecBtn, copySecBtn)
    );
    return;
  }

  if (info.singleCockpitNick) {
    const only = info.singleCockpitNick;
    const sv = cockpitNickView(only);
    const singleMsg = only.isCurrent
      ? tx(
          'Tài khoản Google đang kích hoạt trên phiên chính — bấm Chốt giao việc sẽ đẩy thẳng vào Chat AG.',
          'Tài khoản Google đang kích hoạt — bấm Giao việc sẽ đẩy thẳng vào Chat AG.'
        )
      : only.cockpitAccountId || only.canSwitchAndPin || only.canActivate
      ? tx(
          'App sẽ tự kích hoạt tài khoản này qua Cockpit Tools trước khi đẩy thẳng vào Chat AG.',
          'Ứng dụng sẽ tự kích hoạt tài khoản này qua Cockpit Tools trước khi đẩy thẳng vào Chat AG.'
        )
      : tx(
          'Đang dùng 1 hồ sơ Antigravity trên cửa sổ chính — bấm Chốt giao việc để đẩy thẳng vào Chat AG.',
          'Đang dùng 1 hồ sơ Antigravity trên cửa sổ chính.'
        );
    noticeEl.className = 'dual-ag-notice is-cockpit-single';
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      h(
        'div',
        { class: 'dual-ag-notice-body' },
        iconSvg('bolt', 'dual-ag-ic', 15),
        h(
          'div',
          { class: 'dual-ag-text' },
          h('strong', {}, `${sv.primaryTitle}${sv.planTier ? ` · ${sv.planTier}` : ''}: `),
          singleMsg
        )
      )
    );
    return;
  }

  noticeEl.hidden = true;
  noticeEl.replaceChildren();
}

function syncAg2CopyButton() {
  const ag2Btn = $('#d-copy-ag2');
  if (!ag2Btn || !S.current) return;
  const agProfiles = agProfileNicksInTask(S.current);
  ag2Btn.hidden = agProfiles.length === 0;
  renderDualAgNotice();
  if (!agProfiles.length) return;
  if (agProfiles.length === 1) {
    const v = cockpitNickView(agProfiles[0]);
    setBtnContent(ag2Btn, 'copy', tx('Copy riêng AG #2', 'Copy riêng AG #2'));
    ag2Btn.title = tx(
      `Copy phần prompt dành riêng cho cửa sổ Google phụ (${v.primaryTitle})`,
      `Copy prompt riêng cho cửa sổ độc lập (${v.primaryTitle})`
    );
  } else {
    const names = agProfiles.map((n) => cockpitNickView(n).primaryTitle).join(', ');
    setBtnContent(ag2Btn, 'copy', tx(`Copy riêng ${agProfiles.length} cửa sổ AG phụ`, `Copy riêng (${agProfiles.length} cửa sổ AG)`));
    ag2Btn.title = tx(
      `Copy các khối prompt tách riêng cho ${agProfiles.length} cửa sổ Google phụ: ${names}`,
      `Copy prompt tách riêng cho từng cửa sổ độc lập: ${names}`
    );
  }
}

function fillDrawer() {
  const t = S.current;
  if (!t) return;
  $('#d-status-pill').textContent = statusLabel(t.status);
  $('#d-title').value = t.title || '';
  $('#d-project').value = t.project || S.ag.conversationsDir || '';
  $('#d-goal').value = t.goal || '';
  $('#d-codex').checked = t.codexReview;
  $('#d-errors').replaceChildren();
  $('#d-avail').textContent = availSummaryText();
  renderConvSelector();
  renderAgents();

  const statusBtn = $('#d-status');
  setBtnContent(
    statusBtn,
    t.status === 'done' ? 'refresh' : 'check',
    t.status === 'done' ? tx('Mở chạy lại', 'Mở lại') : tx('Chốt xong', 'Đánh dấu xong')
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
  const t = S.current;
  if (!t) return;
  t.title = $('#d-title').value.trim();
  t.project = $('#d-project').value.trim() || S.ag.conversationsDir || '';
  t.goal = $('#d-goal').value.trim();
  t.codexReview = $('#d-codex').checked;
}

function snapshotTaskFromDrawer({ autoFillDefaults = false } = {}) {
  if (!S.current) return null;
  syncDrawerScalars();
  const t = S.current;
  const agents = (Array.isArray(t.agents) ? t.agents : []).map((a) => {
    let nickId = a.nickId ? String(a.nickId).trim() : '';
    let model = String(a.model || '').trim();
    if (autoFillDefaults) {
      if (!nickId && model) nickId = bestNickForModel(model);
      if (!nickId && !model) nickId = defaultFirstNickId();
      if (nickId && !model) model = defaultModelForNick(nickId);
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
    createdAt: t.createdAt || undefined,
    updatedAt: t.updatedAt || undefined,
    agents,
  };
}

/* ---------- Ready-Nicks Range Slider & Square 1:1 Agent Grid ---------- */
function pickReadyNickForAgent(nickId) {
  if (!S.current) return;
  const nick = findNick(nickId);
  if (!nick) return;
  const bestModel = defaultModelForNick(nickId);
  const emptyAgent = S.current.agents.find(
    (a) => !a.nickId || !findNick(a.nickId) || !cockpitNickView(findNick(a.nickId)).canAssignTask || !a.model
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
  $('#d-avail').textContent = availSummaryText();
  renderAgents();
  syncAg2CopyButton();
}

function addAgentTile() {
  if (!S.current) return;
  const usedIds = S.current.agents.map((a) => a.nickId).filter(Boolean);
  const nId = defaultFirstNickId(usedIds);
  S.current.agents.push({ name: '', nickId: nId, model: defaultModelForNick(nId), mission: '' });
  setDirty(true);
  renderAgents();
  syncAg2CopyButton();
}

function buildReadyRangeControl(sliderId, valId) {
  const presetPills = h(
    'div',
    { class: 'ready-preset-pills', role: 'group', 'aria-label': tx('Mốc hạn mức chọn nhanh', 'Mốc hạn mức nhanh') },
    ...READY_THRESHOLD_PRESETS.map(([pctVal, pctLabel]) =>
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
    'aria-label': tx('Ngưỡng hạn mức sẵn sàng tối thiểu', 'Ngưỡng hạn mức sẵn sàng'),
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
      h('label', { for: sliderId, class: 'ready-range-label' }, tx('Ngưỡng sẵn sàng', 'Ngưỡng sẵn sàng')),
      rangeInput,
      h('span', { id: valId, class: 'ready-range-val mono' }, formatReadyMinLabel(S.readyMinPct))
    )
  );
}

function updateDrawerReadyNickChips() {
  const chipsHost = $('#d-ready-nicks-chips');
  if (!chipsHost || !S.current) return;
  $('#d-avail').textContent = availSummaryText();

  const readyViews = readyViewsMatchingThreshold(S.readyMinPct);
  if (!readyViews.length) {
    chipsHost.replaceChildren(
      h(
        'span',
        { class: 'muted small' },
        S.nicks.length
          ? tx(
              `Không có nick nào có hạn mức 5h ${formatReadyMinLabel(S.readyMinPct)}. Bấm mốc "Mọi nick >0%" ở trên hoặc qua tab Tài khoản làm mới.`,
              `Không có tài khoản nào đạt ngưỡng hạn mức ${formatReadyMinLabel(S.readyMinPct)}.`
            )
          : tx('Chưa có nick nào Sẵn sàng — mở tab Tài khoản để đăng nhập.', 'Chưa có tài khoản sẵn sàng.')
      )
    );
    return;
  }

  const countByNick = new Map();
  (S.current.agents || []).forEach((a) => {
    if (a.nickId) countByNick.set(a.nickId, (countByNick.get(a.nickId) || 0) + 1);
  });

  chipsHost.replaceChildren(
    ...readyViews.map((v) => {
      const assignedCount = countByNick.get(v.nick.id) || 0;
      return h(
        'button',
        {
          type: 'button',
          class: `ready-nick-pill ${assignedCount > 0 ? 'is-picked' : ''}`.trim(),
          title: tx(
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
  const bar = $('#d-ready-nicks');
  if (!bar) return;
  if (!S.current) {
    bar.replaceChildren();
    return;
  }
  if (!$('#d-ready-range')) {
    bar.replaceChildren(
      h(
        'div',
        { class: 'ready-nicks-top' },
        h('span', { class: 'ready-nicks-title' }, tx('Chọn nhanh Nick sẵn sàng theo gói & hạn mức:', 'Chọn nhanh Nick sẵn sàng:')),
        buildReadyRangeControl('d-ready-range', 'd-ready-range-val')
      ),
      h('div', { id: 'd-ready-nicks-chips', class: 'ready-nicks-chips' })
    );
  }
  updateDrawerReadyNickChips();
}

function nickSelect(agent, onPick) {
  const views = S.nicks.map(cockpitNickView);
  const readyList = views.filter((v) => v.canAssignTask);
  const notReadyList = views.filter((v) => !v.canAssignTask);
  const sel = h('select', {
    class: 'nick-select',
    title: 'Chọn Nick thực thi cho Agent này',
    'aria-label': 'Chọn Nick thực thi',
    onchange: (e) => onPick(e.target.value),
  });

  if (!readyList.length && !notReadyList.length) {
    sel.append(h('option', { value: '' }, tx('— Chưa có nick nào đăng nhập —', '— Chưa có nick khả dụng —')));
  } else {
    sel.append(h('option', { value: '' }, tx('— Chọn Nick thực thi —', '— Chọn Nick thực thi —')));
    if (readyList.length) {
      const ogReady = h('optgroup', { label: tx('Nick Sẵn sàng (Còn hạn mức)', 'Tài khoản Sẵn sàng') });
      readyList.forEach((v) => {
        const tierPart = v.planTier ? ` · ${v.planTier}` : ` · ${v.platformLabel}`;
        const activePrefix = v.isCurrent ? '[Đang bật] ' : '';
        ogReady.append(
          h(
            'option',
            { value: v.nick.id },
            `${activePrefix}${v.primaryTitle}${tierPart} · ${v.readyQuotaPct}% (${v.availModels.length} model)`
          )
        );
      });
      sel.append(ogReady);
    }
    if (notReadyList.length) {
      const ogOther = h('optgroup', { label: tx('Tạm hết lượt 0% / Cần xác minh', 'Chưa sẵn sàng') });
      notReadyList.forEach((v) => {
        const tag =
          v.readyState === 'needs_verification'
            ? 'Cần xác minh web'
            : v.readyState === 'exhausted' || v.readyQuotaPct <= 0
            ? 'Hết lượt 0%'
            : 'Chưa đăng nhập';
        const tierPart = v.planTier ? ` · ${v.planTier}` : '';
        ogOther.append(h('option', { value: v.nick.id }, `[${tag}] ${v.primaryTitle}${tierPart}`));
      });
      sel.append(ogOther);
    }
  }

  if (agent.nickId && !views.some((v) => v.nick.id === agent.nickId)) {
    sel.append(h('option', { value: agent.nickId }, `[Cần kiểm tra] ${agent.nickId}`));
  }
  sel.value = agent.nickId || '';
  return sel;
}

function modelSelect(agent, nick, onPick) {
  const sel = h('select', {
    class: 'model-select',
    title: 'Chọn Model đúng theo Nick và Gói đăng ký',
    'aria-label': 'Chọn Agent / Model theo Gói',
    onchange: (e) => onPick(e.target.value),
  });

  if (S.nicks.length && !nick) {
    sel.append(h('option', { value: '' }, tx('— Chọn Nick ở trên trước —', '— Chọn Nick trước —')));
    if (agent.model) {
      sel.append(h('option', { value: agent.model }, `[Chưa gắn nick] ${displayName(agent.model, null)}`));
    }
    sel.value = agent.model || '';
    return sel;
  }

  if (!S.nicks.length) {
    const fallbackAvail = S.available.filter((m) => !isLegacyRemovedModel(m));
    sel.append(h('option', { value: '' }, tx('— Chọn Model khả dụng —', '— Chọn Model —')));
    fallbackAvail.forEach((m) => {
      sel.append(h('option', { value: m.id }, m.displayName || m.id));
    });
    sel.value = agent.model || '';
    return sel;
  }

  const { tier, avail, exhausted } = modelsForNickByTier(nick);
  const tierLabel = tier || nickProviderLabel(nick.provider, nick.authMode);

  const emptyText = avail.length
    ? tx(`— Chọn Model theo gói ${tierLabel} —`, `— Chọn Model gói ${tierLabel} —`)
    : nick.readyState === 'needs_verification'
    ? tx('— Nick cần xác minh web trước —', '— Tài khoản cần xác minh web —')
    : tx(`— Gói ${tierLabel} hiện tạm hết lượt 0% —`, '— Chưa có model còn lượt —');
  sel.append(h('option', { value: '' }, emptyText));

  if (avail.length) {
    const ogAvail = h('optgroup', {
      label: tx(`Model khả dụng theo gói ${tierLabel}`, `Model khả dụng theo gói ${tierLabel}`),
    });
    avail.forEach((m) => {
      const q5 = m.quotaRemaining || (m.quotaPercent != null ? `${Math.round(Number(m.quotaPercent))}%` : '');
      const qw = m.weeklyRemaining || (m.weeklyPercent != null ? `${Math.round(Number(m.weeklyPercent))}%` : '');
      const suffix = `${q5 ? ` · 5h ${q5}` : ''}${qw ? ` · tuần ${qw}` : ''}`;
      ogAvail.append(h('option', { value: m.id }, `${m.displayName || m.id}${suffix}`));
    });
    sel.append(ogAvail);
  }

  if (exhausted.length) {
    const ogEx = h('optgroup', {
      label: tx('Model tạm hết lượt 0%', 'Model tạm hết lượt 0%'),
    });
    exhausted.forEach((m) => {
      const reason = m.weeklyPercent != null && Number(m.weeklyPercent) <= 0 ? '0% tuần' : '0% 5h';
      ogEx.append(
        h(
          'option',
          { value: m.id, disabled: agent.model !== m.id },
          `[${reason}] ${m.displayName || m.id}`
        )
      );
    });
    sel.append(ogEx);
  }

  if (agent.model && !avail.some((m) => m.id === agent.model) && !exhausted.some((m) => m.id === agent.model)) {
    sel.append(
      h(
        'option',
        { value: agent.model },
        `[Không thuộc gói ${tierLabel}] ${displayName(agent.model, nick)}`
      )
    );
  }

  sel.value = agent.model || '';
  return sel;
}

function renderAgents() {
  renderReadyNicksQuickBar();
  renderDualAgNotice();
  const wrap = $('#d-agents');
  if (!wrap) return;
  if (!S.current) {
    wrap.replaceChildren();
    return;
  }
  applyTileScale(S.tileScale, { save: false });

  const dualInfo = analyzeTaskGoogleAccounts(S.current);
  const secondaryNickIds = new Set(dualInfo.secondaryAgNicks.map((n) => n.id));
  const tiles = S.current.agents.map((a, i) => {
    const nick = findNick(a.nickId);
    const nv = nick ? cockpitNickView(nick) : null;
    const p = a.model ? providerOf(a.model) : nickColorKey(nick);
    const m = findNickModel(nick, a.model) || (!nick ? modelInfo(a.model) : null);
    const autoProvider = a.model ? providerOf(a.model) : nick ? nickColorKey(nick) : 'agent';
    const autoName = `${autoProvider}-${i + 1}`;

    const nameInput = h('input', {
      class: 'agent-name-input',
      value: a.name || '',
      placeholder: autoName,
      title: 'Tên định danh Agent trên swarm (để trống sẽ tự đặt)',
      'aria-label': 'Tên định danh Agent',
      oninput: (e) => {
        a.name = e.target.value;
        setDirty(true);
      },
    });

    const miniMana =
      a.model && m
        ? h(
            'span',
            { class: 'agent-mini-quota', title: m.quotaResets ? fmtReset(m.quotaResets) : '' },
            quotaBar(m.quotaPercent),
            h(
              'span',
              {},
              m.quotaRemaining ||
                (m.quotaPercent != null ? `${Math.round(Number(m.quotaPercent))}%` : m.weeklyRemaining ? `W:${m.weeklyRemaining}` : 'OK')
            )
          )
        : nv
        ? h('span', { class: 'agent-mini-quota' }, `${nv.availModels.length} model`)
        : null;

    const provAttr = agentProviderAttr(a);
    const provDot = h('span', {
      class: 'agent-prov-dot',
      'data-provider': provAttr,
      'aria-hidden': 'true',
    });
    provDot.style.setProperty('--c', providerCssVar(p));

    const removeTitle = tx('Xoá ô Agent này', 'Xoá Agent');
    const agentTile = h(
      'div',
      { class: `agent p-${p}` },
      h(
        'div',
        { class: 'agent-top' },
        provDot,
        h('div', { class: 'agent-handle' }, h('span', { class: 'agent-at' }, '@'), nameInput),
        nv && nv.planTier ? planBadgeEl(nv.planTier) : null,
        h(
          'button',
          {
            type: 'button',
            class: 'icon-btn',
            title: removeTitle,
            'aria-label': removeTitle,
            onclick: () => {
              S.current.agents.splice(i, 1);
              setDirty(true);
              renderAgents();
              syncAg2CopyButton();
            },
          },
          iconSvg('close')
        )
      ),
      h(
        'div',
        { class: 'agent-field-block' },
        h(
          'div',
          { class: 'agent-field-head' },
          h('span', { class: 'agent-field-label' }, tx('Nick thực thi & Gói', 'Nick thực thi & Gói')),
          nv
            ? h(
                'span',
                { class: `pin-tag ${nv.canAssignTask ? 'ok' : 'warn'}` },
                nv.canAssignTask
                  ? `${nv.readyQuotaPct}%`
                  : nv.readyState === 'needs_verification'
                  ? 'Xác minh'
                  : '0% hết lượt'
              )
            : null
        ),
        nickSelect(a, (v) => {
          a.nickId = v;
          const nextNick = findNick(v);
          const { avail } = modelsForNickByTier(nextNick);
          if (!a.model || !avail.some((x) => x.id === a.model)) {
            a.model = defaultModelForNick(v);
            if (!a.name || /^(gpt|gemini|claude|codex|other|agent)-\d+$/.test(a.name)) a.name = '';
          }
          setDirty(true);
          renderAgents();
          syncAg2CopyButton();
        }),
        nv
          ? h(
              'div',
              { class: 'agent-nick-sub' },
              h('span', { class: 'agent-nick-email', title: nv.primaryTitle }, nv.primaryTitle),
              nick && secondaryNickIds.has(nick.id) && (dualInfo.hasDualGoogle || dualInfo.secondaryAgNicks.length >= 1)
                ? h(
                    'button',
                    {
                      type: 'button',
                      class: 'agent-copy-win-btn',
                      title: tx(
                        `Copy prompt riêng chỉ cho cửa sổ ${nv.primaryTitle}`,
                        `Copy prompt riêng cho cửa sổ ${nv.primaryTitle}`
                      ),
                      onclick: () => copySecondaryAgPrompt(nick.id),
                    },
                    iconSvg('copy'),
                    h('span', {}, 'Copy riêng')
                  )
                : h('span', { class: 'muted', title: nick.pinReason || '' }, pinModeShort(nick))
            )
          : h(
              'div',
              { class: 'agent-nick-sub' },
              h(
                'span',
                { class: 'warn-text' },
                a.nickId
                  ? tx(`Hồ sơ không tồn tại: ${a.nickId}`, `Hồ sơ không tồn tại: ${a.nickId}`)
                  : tx('Chưa chọn nick thực thi', 'Chưa chọn nick')
              )
            )
      ),
      h(
        'div',
        { class: 'agent-field-block' },
        h(
          'div',
          { class: 'agent-field-head' },
          h(
            'span',
            { class: 'agent-field-label' },
            nv && nv.planTier ? `Model gói ${nv.planTier}` : tx('Model theo Nick', 'Model theo Nick')
          ),
          miniMana
        ),
        modelSelect(a, nick, (v) => {
          a.model = v;
          if (!a.name || /^(gpt|gemini|claude|codex|other|agent)-\d+$/.test(a.name)) a.name = '';
          setDirty(true);
          renderAgents();
        })
      ),
      h('textarea', {
        class: 'agent-mission',
        'aria-label': 'Nhiệm vụ riêng của Agent',
        placeholder: tx(
          'Nhiệm vụ riêng của Agent này (VD: Thiết kế giao diện bảng điều phối)...',
          'Nhập nhiệm vụ riêng cho Agent này...'
        ),
        value: a.mission || '',
        oninput: (e) => {
          a.mission = e.target.value;
          setDirty(true);
        },
      })
    );
    agentTile.style.setProperty('--c', providerCssVar(p));
    return agentTile;
  });

  const readyCount = readyViewsMatchingThreshold(S.readyMinPct).length;
  const addTile = h(
    'button',
    {
      type: 'button',
      class: 'agent-add-tile',
      title: tx('Thêm một ô Agent vuông mới vào đội hình', 'Thêm ô Agent mới'),
      onclick: () => addAgentTile(),
    },
    h('span', { class: 'add-tile-plus', 'aria-hidden': 'true' }, iconSvg('plus', '', 18)),
    h('span', { class: 'add-tile-title' }, tx('Thêm ô Agent', 'Thêm ô Agent')),
    h(
      'span',
      { class: 'add-tile-sub' },
      readyCount > 0
        ? tx(`Đang có ${readyCount} nick đạt ngưỡng chia việc song song`, `${readyCount} nick sẵn sàng để phân công`)
        : tx('Thêm Agent mới và gắn Nick thực thi', 'Thêm Agent mới')
    )
  );

  wrap.replaceChildren(...tiles, addTile);
}

function renderErrors(errors) {
  const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
  $('#d-errors').replaceChildren(...(list.length ? [h('div', { class: 'msg' }, h('ul', {}, list.map((e) => h('li', {}, e))))] : []));
}

async function writeClipboardReliable(text) {
  const str = String(text || '');
  if (!str) throw new Error('Nội dung trống');
  try {
    await callBridge('copy', str);
    return true;
  } catch (err) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str);
      return true;
    }
    throw err;
  }
}

async function saveSnapshot(snap, reqToken, origIdRef, snapRev) {
  const saved = await callBridge('saveTask', snap);
  await loadTasks();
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
  const v = await callBridge('validateTask', snap);
  if (S.current && S.drawerToken === reqToken && S.current.id === origIdRef.id) {
    renderErrors(v.ok ? [] : v.errors);
  }
  return v;
}

async function saveDraft() {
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
    toast(tx('Đã lưu nháp.', 'Đã lưu việc'));
  } catch (e) {
    toast(e.message || 'Không lưu được việc');
  } finally {
    S.saving = false;
    btn.disabled = false;
  }
}

async function copyPrompt() {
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

    setBtnContent(btn, 'check', tx('Đã copy xong!', 'Đã copy!'));
    btn.classList.add('copied');
    clearTimeout(S.timers.copyBtn);
    S.timers.copyBtn = setTimeout(() => {
      btn.classList.remove('copied');
      setBtnContent(btn, 'copy', 'Copy prompt');
    }, 2200);

    if (v && !v.ok && Array.isArray(v.errors) && v.errors.length) {
      toast(tx('Đã copy prompt (có lưu ý kiểm tra ở khung trên).', 'Đã copy prompt (kèm lưu ý kiểm tra).'));
    } else {
      toast(
        saved.conversationId
          ? tx('Đã copy prompt! Qua Antigravity dán vào phiên chat đã chọn.', 'Đã copy prompt cho cuộc trò chuyện đã chọn.')
          : tx('Đã copy prompt! Mở chat mới trong Antigravity rồi dán vào.', 'Đã copy prompt. Dán vào chat Antigravity.')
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
  if (!rawTask) return;
  if (btn) btn.disabled = true;
  const snap = JSON.parse(JSON.stringify(rawTask));
  ensureAgentNickDefaults(snap);
  const info = planTaskAgWindows(snap);
  const secNicks = info.secondaryAgNicks;
  const specificId = typeof targetNickId === 'string' && targetNickId ? targetNickId : null;
  try {
    const hasSecondaryChannel = Boolean(getBridgeFn('secondaryAgPrompt'));
    let text = null;
    if (hasSecondaryChannel) {
      // Pass FULL snap (all agents intact) + specificId so backend preserves multi-account context (distinctAgNickIds >= 2)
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
      toast(tx('Chưa có agent nào gắn vào cửa sổ Antigravity phụ (AG #2).', 'Chưa có agent dùng cửa sổ Antigravity phụ.'));
      return;
    }
    await writeClipboardReliable(text);
    if (specificId) {
      const targetNick = findNick(specificId);
      const label = targetNick ? cockpitNickView(targetNick).primaryTitle : specificId;
      toast(tx(`Đã copy prompt riêng cho cửa sổ độc lập ${label}!`, `Đã copy prompt riêng cho cửa sổ ${label}.`));
    } else if (secNicks.length >= 2) {
      const names = secNicks.map((n) => cockpitNickView(n).primaryTitle).join(', ');
      toast(
        tx(
          `Đã copy ${secNicks.length} khối prompt tách riêng (${names}) — dán từng khối vào đúng cửa sổ AG tương ứng!`,
          `Đã copy prompt tách riêng cho ${secNicks.length} cửa sổ Antigravity độc lập (${names}).`
        )
      );
    } else {
      const onlyLabel = secNicks[0] ? cockpitNickView(secNicks[0]).primaryTitle : 'Antigravity #2';
      toast(tx(`Đã copy phần prompt riêng cho cửa sổ độc lập ${onlyLabel}!`, `Đã copy prompt riêng cho ${onlyLabel}.`));
    }
  } catch (e) {
    toast(e.message || 'Không copy được prompt AG phụ');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function copySecondaryAgPrompt(targetNickId = null) {
  if (!S.current) return;
  const snap = snapshotTaskFromDrawer({ autoFillDefaults: true });
  if (!snap) return;
  await copySecondaryAgPromptForTask(snap, targetNickId, null);
}

async function dispatch() {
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
      toast(v.errors[0] || tx('Kiểm tra lại thông tin trước khi chốt giao việc.', 'Vui lòng điền đủ thông tin trước khi giao việc.'));
      return;
    }
    const saved = await saveSnapshot(snap, reqToken, origIdRef, snapRev);
    const res = await performAgDispatch(saved);
    const winPlan = planTaskAgWindows(saved);
    const hasSecWin = Boolean((res && res.hasSecondaryWindow) || winPlan.secondaryAgNicks.length > 0);
    const updatedTask = (res && res.task) || {
      ...saved,
      status: 'running',
      conversationId: (res && res.conversationId) || saved.conversationId || null,
      chatMode: (res && res.conversationId) || saved.conversationId ? 'existing' : saved.chatMode,
    };

    if (!wasNewTask && !S.tasks.some((x) => x.id === updatedTask.id)) return;
    await loadNickCatalog();
    await loadTasks();
    await loadAgConversations(updatedTask.project);
    syncAllViews();

    if (res && res.pushed) {
      if (hasSecWin) {
        toast(
          tx(
            'Đã đẩy Acc #1 vào Chat AG chính! Bấm "Copy riêng AG #2" & mở cửa sổ riêng cho Acc #2 để chạy song song.',
            'Đã gửi Acc #1 vào Chat AG chính. Hãy mở cửa sổ riêng và bấm Copy riêng AG #2 cho tài khoản phụ.'
          )
        );
      } else {
        toast(
          res.mode === 'existing'
            ? tx(`Đã đẩy thẳng prompt vào phiên chat AG hiện có (${String(res.conversationId || '').slice(0, 8)})!`, 'Đã gửi thẳng prompt vào phiên chat Antigravity hiện có.')
            : tx('Đã tự tạo chat mới & đẩy thẳng prompt vào Antigravity!', 'Đã đẩy thẳng công việc vào chat mới trong Antigravity.')
        );
      }
    } else if (!winPlan.acc1 && winPlan.secondaryAgNicks.length > 0) {
      toast(
        tx(
          'Việc dùng cửa sổ Antigravity cô lập — hãy bấm "Mở cửa sổ riêng" & "Copy riêng AG #2" để dán chạy trên phiên riêng!',
          'Công việc gắn cửa sổ Antigravity cô lập — hãy mở cửa sổ riêng và dán prompt riêng để chạy.'
        )
      );
    } else {
      toast(
        updatedTask.conversationId
          ? tx(`Chưa nối được AG Daemon — đã copy sẵn prompt cho phiên chat (${updatedTask.conversationId.slice(0, 8)}).`, 'Đã copy prompt cho cuộc trò chuyện đã chọn.')
          : tx('Đã copy sẵn prompt vào clipboard! Mở chat trong Antigravity để dán chạy.', 'Đã sao chép prompt vào clipboard.')
      );
    }

    if (isStillCurrent()) {
      if (S.editRev === snapRev) {
        applySavedToCurrent(updatedTask);
        setDirty(false);
        fillDrawer();
      } else {
        S.current.status = updatedTask.status;
        S.current.conversationId = updatedTask.conversationId;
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
  if (S.dispatching || !S.current || !S.current.id) return;
  const targetId = S.current.id;
  if (S.confirmDeleteId !== targetId) {
    S.confirmDeleteId = targetId;
    const btn = $('#d-delete');
    setBtnContent(btn, 'alert', tx('Chốt xoá?', 'Chắc chắn xoá?'));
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
    await loadTasks();
    toast(tx('Đã xoá việc.', 'Đã xoá việc'));
  } catch (e) {
    toast(e.message || 'Không xoá được việc');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- Live Conversation / Swarm Transcript Preview ---------- */
async function setupChat() {
  clearTimeout(S.timers.chat);
  S.chatPollToken += 1;
  S.lastSeq = 0;
  const t = S.current;
  if (!t) return;
  const linked = Boolean(t.conversationId);
  $('#d-chat-wrap').hidden = !linked;
  $('#d-chat').replaceChildren();
  $('#d-run').textContent = '';
  if (linked) pollChat();
}

async function pollChat() {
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
      if (S.lastSeq === 0) box.replaceChildren();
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
        box.replaceChildren(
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
        box.replaceChildren(
          h('div', { class: 'muted small' }, tx('Phiên chat này chưa có tin nhắn hiển thị.', 'Chưa có tin nhắn trong phiên này.'))
        );
      }
    }
    if (S.ag.connected && getBridgeFn('agRunState')) {
      try {
        const r = await callBridge('agRunState', reqConvId);
        if (stale()) return;
        $('#d-run').textContent =
          r.runState === 'RUN_STATE_RUNNING' ? tx('đang chạy trực tiếp', 'đang chạy') : tx('đang chờ lệnh', 'đang chờ');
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

/* ---------- Accounts: Cockpit Tools Overview (#view-accounts) ---------- */
function updateCockpitReadyBannerChips(views) {
  const countsHost = $('#ck-summary-counts');
  const stripHost = $('#ck-ready-strip');
  if (!countsHost || !stripHost) return;

  const totalCount = views.length;
  const filteredReady = views.filter((v) => passesReadyThreshold(v, S.readyMinPct));
  const verifyViews = views.filter((v) => v.readyState === 'needs_verification');

  countsHost.replaceChildren(
    ...[
      h('span', { class: 'ck-stat' }, `Tất cả: ${totalCount}`),
      h('span', { class: 'ck-stat ready' }, `Sẵn sàng (${formatReadyMinLabel(S.readyMinPct)}): ${filteredReady.length}`),
      verifyViews.length > 0 ? h('span', { class: 'ck-stat verify' }, `Cần xác minh: ${verifyViews.length}`) : null,
    ].filter(Boolean)
  );

  stripHost.replaceChildren(
    h(
      'span',
      { class: 'ck-ready-strip-label' },
      filteredReady.length
        ? tx('Nick đạt ngưỡng:', 'Tài khoản đạt ngưỡng:')
        : views.length
        ? tx(
            `Chưa có nick nào đạt ${formatReadyMinLabel(S.readyMinPct)} — chọn mốc >0% hoặc bấm Mở cửa sổ để đăng nhập.`,
            `Không có tài khoản nào đạt hạn mức ${formatReadyMinLabel(S.readyMinPct)}.`
          )
        : tx('Chưa phát hiện hồ sơ tài khoản nào.', 'Chưa có tài khoản sẵn sàng.')
    ),
    ...filteredReady.map((v) =>
      h(
        'button',
        {
          type: 'button',
          class: `ck-ready-chip ${v.isReady ? '' : 'cockpit-only'}`.trim(),
          title: tx(
            `Bấm để mở bảng Việc mới với nick ${v.primaryTitle} (${v.planTier || v.platformLabel} · ${v.readyQuotaPct}%)`,
            `Giao việc ngay bằng tài khoản ${v.primaryTitle} (${v.readyQuotaPct}%)`
          ),
          onclick: () => openTaskWithNick(v.nick.id),
        },
        h('span', { class: `dot-ready ${v.isReady ? '' : 'cockpit-only'}`.trim() }),
        h('span', { class: 'ck-ready-chip-email' }, v.primaryTitle),
        v.planTier ? planBadgeEl(v.planTier) : null,
        h('span', { class: 'rn-pct' }, `${v.readyQuotaPct}%`)
      )
    )
  );
}

function renderCockpitReadyBanner(views) {
  const banner = $('#ck-ready-banner');
  if (!banner) return;
  if (!$('#ck-ready-range')) {
    banner.replaceChildren(
      h(
        'div',
        { class: 'ck-ready-head' },
        h('div', { id: 'ck-summary-counts', class: 'ck-summary-counts' }),
        buildReadyRangeControl('ck-ready-range', 'ck-ready-range-val')
      ),
      h('div', { id: 'ck-ready-strip', class: 'ck-ready-strip' })
    );
  }
  updateCockpitReadyBannerChips(views);
}

function renderQuotaCell(cell) {
  const blocked = Boolean(cell.blockedByWeekly);
  const hasPct = !blocked && cell.pct !== null && cell.pct !== undefined && Number.isFinite(Number(cell.pct));
  const pctNum = hasPct ? Math.max(0, Math.min(100, Math.round(Number(cell.pct)))) : blocked ? 0 : null;

  let stateCls = 'unknown';
  if (pctNum !== null) {
    if (pctNum >= 50) stateCls = 'ok';
    else if (pctNum >= 15) stateCls = 'warn';
    else stateCls = 'bad';
  }

  const barFill = h('i');
  barFill.style.width = pctNum !== null ? `${pctNum}%` : '100%';
  const qbar = h('div', { class: `ck-qbar ${stateCls}` }, barFill);

  const subText = fmtCockpitCountdown(cell.resetAt, cell.note, blocked);
  return h(
    'div',
    { class: 'ck-qbox' },
    h(
      'div',
      { class: 'ck-qtop' },
      h('span', { class: 'ck-qlabel', title: cell.label || '' }, cell.label || ''),
      h('span', { class: `ck-qpct ${stateCls}` }, pctNum !== null ? `${pctNum}%` : '—')
    ),
    qbar,
    h('div', { class: `ck-qsub ${blocked ? 'blocked' : ''}`, title: subText }, subText)
  );
}

async function handleActivateNick(nick, btn) {
  if (btn) btn.disabled = true;
  try {
    const activateFn = getBridgeFn('activateNick');
    if (activateFn) {
      const r = await activateFn(nick.id);
      if (r && Array.isArray(r.nicks)) {
        applyNickCatalog(r);
        syncAllViews();
      }
      toast(
        (r && r.hint) ||
          tx(
            `Đã kích hoạt "${(r && r.switchedTo) || nick.email || nick.label}" làm nick chính!`,
            `Đã chuyển sang tài khoản "${(r && r.switchedTo) || nick.email || nick.label}".`
          )
      );
      await refreshStatus();
    } else {
      await handleOpenNick(nick, btn);
    }
  } catch (e) {
    toast(e.message || 'Không kích hoạt được tài khoản');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleOpenNick(nick, btn) {
  if (btn) btn.disabled = true;
  try {
    const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
    if (!openFn) throw new Error('Chưa kết nối kênh mở cửa sổ tài khoản.');
    const r = await openFn(nick.id);
    toast(
      (r && (r.hint || r.output)) ||
        (r && r.ok !== false
          ? tx('Đã mở cửa sổ ứng dụng cho tài khoản này!', 'Đã mở cửa sổ ứng dụng.')
          : 'Không mở được cửa sổ.')
    );
    await refreshStatus();
    setTimeout(refreshStatus, 4000);
  } catch (e) {
    toast(e.message || 'Lỗi khi mở cửa sổ tài khoản');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleVerifyNickWeb(nick, btn) {
  if (btn) btn.disabled = true;
  try {
    const verifyFn = getBridgeFn('verifyNickWeb');
    if (verifyFn) {
      const r = await verifyFn(nick.id);
      toast((r && r.hint) || tx('Đã mở xác minh web trên trình duyệt.', 'Đã mở trang xác minh tài khoản.'));
      await refreshStatus();
      setTimeout(refreshStatus, 4500);
    } else {
      await handleOpenNick(nick, btn);
    }
  } catch (e) {
    toast(e.message || 'Không mở được xác minh web');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleRefreshSingleNick(nick, btn) {
  if (btn) btn.disabled = true;
  try {
    const refFn = getBridgeFn('refreshNickQuota');
    if (refFn) {
      const cat = await refFn(nick.id);
      if (cat && Array.isArray(cat.nicks)) applyNickCatalog(cat);
      await refreshStatus();
      if (cat && cat.refreshError) {
        toast(
          tx(
            `Không quét trực tiếp được (${cat.refreshError}) — đã tải dữ liệu cache cục bộ.`,
            `Làm mới trực tiếp thất bại (${cat.refreshError}); đang hiển thị dữ liệu cache cục bộ.`
          )
        );
      } else {
        toast(tx('Đã cập nhật hạn mức tài khoản.', 'Đã làm mới hạn mức tài khoản.'));
      }
    } else {
      await refreshModels();
    }
  } catch (e) {
    toast(e.message || 'Không làm mới được hạn mức');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderCockpitCard(v) {
  const n = v.nick;
  const colorKey = nickColorKey(n);
  const offlineClass = !n.loggedIn && !v.cockpitReady && v.readyState !== 'needs_verification' ? 'is-offline' : '';
  const currentClass = v.isCurrent ? 'is-current' : '';
  const readyClass = v.isReady ? 'is-ready' : v.cockpitReady ? 'is-cockpit-ready' : '';

  const headBadges = [];
  if (v.planTier) headBadges.push(planBadgeEl(v.planTier));
  if (v.isCurrent) {
    headBadges.push(h('span', { class: 'ck-pill current' }, tx('Đang kích hoạt', 'Đang kích hoạt')));
  } else if (v.readyState === 'needs_verification') {
    headBadges.push(h('span', { class: 'ck-pill verify' }, 'CẦN XÁC MINH WEB'));
  } else if (v.readyState === 'exhausted') {
    headBadges.push(h('span', { class: 'ck-pill exhausted' }, tx('Hết lượt 5h', 'Hết lượt 5h')));
  } else if (v.isReady || v.cockpitReady) {
    headBadges.push(h('span', { class: 'ck-pill ready' }, 'Sẵn sàng'));
  } else {
    headBadges.push(h('span', { class: 'ck-pill offline' }, 'Chưa đăng nhập'));
  }

  let bodyContent = null;
  if (v.readyState === 'needs_verification') {
    const verifyBtn = h(
      'button',
      { type: 'button', class: 'btn primary small' },
      iconSvg('alert'),
      h('span', { class: 'btn-label' }, 'Xác minh web')
    );
    verifyBtn.addEventListener('click', () => handleVerifyNickWeb(n, verifyBtn));
    const copyLinkBtn = h(
      'button',
      { type: 'button', class: 'btn small' },
      iconSvg('copy'),
      h('span', { class: 'btn-label' }, 'Sao chép link xác minh')
    );
    copyLinkBtn.addEventListener('click', async () => {
      try {
        await writeClipboardReliable(v.verifyUrl || DEFAULT_VERIFY_URL);
        toast(tx('Đã sao chép liên kết xác minh vào clipboard.', 'Đã sao chép liên kết xác minh.'));
      } catch (e) {
        toast(e.message || 'Không sao chép được liên kết');
      }
    });
    bodyContent = h(
      'div',
      { class: 'ck-verify-box' },
      h('div', { class: 'ck-verify-actions' }, verifyBtn, copyLinkBtn),
      h('div', { class: 'ck-empty-quota' }, 'Tài khoản Google yêu cầu xác minh trên trình duyệt trước khi lấy hạn mức')
    );
  } else if (Array.isArray(v.quotaGrid) && v.quotaGrid.length > 0) {
    bodyContent = h('div', { class: 'ck-quota-grid' }, ...v.quotaGrid.map(renderQuotaCell));
  } else {
    const sampleModels = v.availModels.slice(0, 4).map((m) => m.displayName || m.id);
    bodyContent = h(
      'div',
      { class: 'ck-model-summary' },
      h(
        'div',
        { class: 'ck-model-summary-head' },
        n.loggedIn || v.cockpitReady
          ? `${v.availModels.length} model sẵn sàng theo gói ${v.planTier || 'Mặc định'}`
          : tx('Chưa đăng nhập hồ sơ này', 'Tài khoản chưa đăng nhập')
      ),
      sampleModels.length
        ? h('div', { class: 'model-pills' }, ...sampleModels.map((nm) => h('span', { class: 'model-pill' }, nm)))
        : h(
            'div',
            { class: 'muted small' },
            n.pinReason || tx('Bấm "Mở cửa sổ" bên dưới để đăng nhập và nạp hạn mức.', 'Bấm "Mở cửa sổ" để đăng nhập.')
          )
    );
  }

  // Primary 3-button labeled action row: Kích hoạt / Mở cửa sổ / Giao việc
  const activateBtn = h(
    'button',
    {
      type: 'button',
      class: `ck-main-btn ${v.isCurrent ? 'is-active-nick' : 'activate'}`.trim(),
      disabled: !v.isCurrent && !v.canActivate && v.readyState === 'needs_verification',
      title: v.isCurrent
        ? tx('Tài khoản này đang là nick chính đang dùng', 'Tài khoản đang kích hoạt')
        : tx('Chuyển tài khoản này làm nick chính qua Cockpit Tools / Auth', 'Kích hoạt làm tài khoản chính'),
    },
    iconSvg(v.isCurrent ? 'check' : 'bolt'),
    h('span', {}, v.isCurrent ? tx('Đang dùng', 'Đang dùng') : tx('Kích hoạt', 'Kích hoạt'))
  );
  activateBtn.addEventListener('click', () => handleActivateNick(n, activateBtn));

  const openWinBtn = h(
    'button',
    {
      type: 'button',
      class: 'ck-main-btn',
      title: tx(
        'Mở thực sự cửa sổ Antigravity / cửa sổ riêng --user-data-dir / terminal GPT · Codex',
        'Mở cửa sổ ứng dụng của tài khoản này'
      ),
    },
    iconSvg('external'),
    h('span', {}, tx('Mở cửa sổ', 'Mở cửa sổ'))
  );
  openWinBtn.addEventListener('click', () => handleOpenNick(n, openWinBtn));

  const assignTaskBtn = h(
    'button',
    {
      type: 'button',
      class: 'ck-main-btn assign',
      disabled: !v.canAssignTask,
      title: v.canAssignTask
        ? tx(`Giao việc ngay bằng ${v.primaryTitle} (${v.readyQuotaPct}%)`, `Giao việc bằng ${v.primaryTitle}`)
        : tx('Nick này hiện hết lượt 0% hoặc chưa xác minh nên tạm khoá Giao việc', 'Tài khoản chưa đủ hạn mức khả dụng (> 0%)'),
    },
    iconSvg('plus'),
    h('span', {}, tx('Giao việc', 'Giao việc'))
  );
  assignTaskBtn.addEventListener('click', () => openTaskWithNick(n.id));

  const timeText = v.lastSwitchedAt
    ? `Chuyển: ${fmtDateTimeCockpit(v.lastSwitchedAt)}`
    : v.lastRefreshedAt
    ? `Làm mới: ${fmtDateTimeCockpit(v.lastRefreshedAt)}`
    : tx('Chưa có mốc làm mới', 'Chưa cập nhật');

  const refreshActBtn = h(
    'button',
    {
      type: 'button',
      class: 'ck-act-btn ck-icon-btn',
      title: tx('Làm mới hạn mức tài khoản', 'Làm mới hạn mức'),
      'aria-label': tx('Làm mới hạn mức tài khoản', 'Làm mới hạn mức'),
    },
    iconSvg('refresh')
  );
  refreshActBtn.addEventListener('click', () => handleRefreshSingleNick(n, refreshActBtn));

  const copyActBtn = h(
    'button',
    {
      type: 'button',
      class: 'ck-act-btn ck-icon-btn',
      title: tx('Sao chép email tài khoản', 'Sao chép email'),
      'aria-label': tx('Sao chép email tài khoản', 'Sao chép email'),
    },
    iconSvg('copy')
  );
  copyActBtn.addEventListener('click', async () => {
    try {
      await writeClipboardReliable(v.email || v.primaryTitle);
      toast(tx(`Đã sao chép "${v.email || v.primaryTitle}"`, `Đã sao chép "${v.email || v.primaryTitle}"`));
    } catch (e) {
      toast(e.message || 'Không sao chép được');
    }
  });

  let deleteActBtn = null;
  if (!n.builtIn) {
    const confirming = S.confirmDeleteNickId === n.id;
    const delLabel = tx('Xoá hồ sơ phụ này', 'Xoá hồ sơ');
    deleteActBtn = h(
      'button',
      {
        type: 'button',
        class: `ck-act-btn ck-icon-btn danger ${confirming ? 'confirming' : ''}`.trim(),
        title: delLabel,
        'aria-label': delLabel,
      },
      confirming ? [iconSvg('trash'), h('span', { class: 'btn-label' }, 'Xoá?')] : iconSvg('trash')
    );
    deleteActBtn.addEventListener('click', () => handleDeleteNick(n, deleteActBtn));
  }

  const providerColor = providerCssVar(v.platformKey);
  const avatarEl = h(
    'div',
    {
      class: 'ck-avatar',
      'data-provider': v.platformKey,
      'aria-hidden': 'true',
    },
    nickMonogram(v)
  );
  avatarEl.style.setProperty('--c', providerColor);

  const cardEl = h(
    'article',
    {
      class: `ck-card p-${colorKey} ${currentClass} ${readyClass} ${offlineClass}`.trim(),
      'data-nick-id': n.id,
    },
    h(
      'div',
      { class: 'ck-card-head' },
      avatarEl,
      h(
        'div',
        { class: 'ck-ident' },
        h('div', { class: 'ck-email selectable', title: v.primaryTitle }, v.primaryTitle),
        v.secondaryLabel ? h('div', { class: 'ck-sublabel', title: v.secondaryLabel }, v.secondaryLabel) : null
      ),
      h('div', { class: 'ck-head-badges' }, ...headBadges)
    ),
    h(
      'div',
      { class: 'ck-card-tags' },
      h('span', { class: 'ck-meta-tag platform' }, v.platformLabel),
      h('span', { class: 'ck-meta-tag' }, authModeReadable(n.authMode, n)),
      h('span', { class: 'ck-meta-tag mono' }, `${v.availModels.length} model khả dụng`)
    ),
    h('div', { class: 'ck-card-body' }, bodyContent),
    h('div', { class: 'ck-primary-actions' }, activateBtn, openWinBtn, assignTaskBtn),
    h(
      'div',
      { class: 'ck-card-foot' },
      h('span', { class: 'ck-foot-time', title: timeText }, timeText),
      h('div', { class: 'ck-foot-actions' }, refreshActBtn, copyActBtn, deleteActBtn)
    )
  );
  cardEl.style.setProperty('--c', providerColor);
  return cardEl;
}

function renderCockpitOverview() {
  const allViews = S.nicks.map(cockpitNickView);
  renderCockpitReadyBanner(allViews);

  document.querySelectorAll('[data-ck-platform]').forEach((b) => {
    b.classList.toggle('active', b.dataset.ckPlatform === S.acctPlatform);
  });
  document.querySelectorAll('[data-ck-state]').forEach((b) => {
    b.classList.toggle('active', b.dataset.ckState === S.acctStateFilter);
  });
  const sortEl = $('#ck-sort');
  if (sortEl && sortEl.value !== S.acctSort) sortEl.value = S.acctSort;

  const q = S.acctSearch.trim().toLowerCase();
  const filtered = allViews.filter((v) => {
    if (S.acctPlatform !== 'all' && v.platformKey !== S.acctPlatform) return false;
    if (S.acctStateFilter === 'ready' && !v.canAssignTask) return false;
    if (S.acctStateFilter === 'current' && !v.isCurrent) return false;
    if (S.acctStateFilter === 'needs_verification' && v.readyState !== 'needs_verification') return false;
    if (q) {
      const hay = [
        v.email,
        v.primaryTitle,
        v.secondaryLabel,
        v.planTier,
        v.platformLabel,
        authModeReadable(v.nick.authMode, v.nick),
        v.nick.id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (S.acctSort === 'ready') {
      if (a.canAssignTask !== b.canAssignTask) return a.canAssignTask ? -1 : 1;
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (b.readyQuotaPct !== a.readyQuotaPct) return b.readyQuotaPct - a.readyQuotaPct;
      if (b.totalQuotaScore !== a.totalQuotaScore) return b.totalQuotaScore - a.totalQuotaScore;
      return a.primaryTitle.localeCompare(b.primaryTitle);
    }
    if (S.acctSort === 'recent') {
      if (b.recentEpoch !== a.recentEpoch) return b.recentEpoch - a.recentEpoch;
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return b.totalQuotaScore - a.totalQuotaScore;
    }
    if (b.totalQuotaScore !== a.totalQuotaScore) return b.totalQuotaScore - a.totalQuotaScore;
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (a.canAssignTask !== b.canAssignTask) return a.canAssignTask ? -1 : 1;
    return a.primaryTitle.localeCompare(b.primaryTitle);
  });

  const grid = $('#cockpit-grid');
  if (!grid) return;

  if (!filtered.length) {
    const resetBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn small',
        onclick: () => {
          S.acctSearch = '';
          S.acctPlatform = 'all';
          S.acctStateFilter = 'all';
          const sInput = $('#ck-search');
          if (sInput) sInput.value = '';
          renderCockpitOverview();
        },
      },
      tx('Xoá bộ lọc tìm kiếm', 'Đặt lại bộ lọc')
    );
    grid.replaceChildren(
      h(
        'div',
        { class: 'ck-empty-grid' },
        h(
          'div',
          {},
          allViews.length
            ? tx('Không có tài khoản nào khớp bộ lọc hiện tại.', 'Không tìm thấy tài khoản phù hợp.')
            : tx('Chưa phát hiện hồ sơ tài khoản nào.', 'Chưa có tài khoản.')
        ),
        allViews.length ? resetBtn : null
      )
    );
    return;
  }

  grid.replaceChildren(...filtered.map(renderCockpitCard));
}

function initCockpitToolbar() {
  const searchEl = $('#ck-search');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      S.acctSearch = e.target.value || '';
      renderCockpitOverview();
    });
  }

  document.querySelectorAll('[data-ck-platform]').forEach((btn) => {
    btn.addEventListener('click', () => {
      S.acctPlatform = btn.dataset.ckPlatform || 'all';
      renderCockpitOverview();
    });
  });

  document.querySelectorAll('[data-ck-state]').forEach((btn) => {
    btn.addEventListener('click', () => {
      S.acctStateFilter = btn.dataset.ckState || 'all';
      renderCockpitOverview();
    });
  });

  const sortEl = $('#ck-sort');
  if (sortEl) {
    sortEl.addEventListener('change', (e) => {
      S.acctSort = e.target.value || 'quota';
      renderCockpitOverview();
    });
  }

  const addNickBtn = $('#ck-btn-add-nick');
  if (addNickBtn) {
    addNickBtn.addEventListener('click', () => {
      const form = $('#nick-form');
      if (form) {
        form.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const visibleInput = form.querySelector('.nick-fields:not([hidden]) input');
        if (visibleInput) setTimeout(() => visibleInput.focus(), 260);
      }
    });
  }

  const cockpitBtn = $('#ck-btn-open-cockpit');
  if (cockpitBtn) {
    cockpitBtn.addEventListener('click', async () => {
      const fn = getBridgeFn('openCockpit');
      if (!fn) {
        toast(tx('Chưa tìm thấy ứng dụng Cockpit Tools.', 'Chưa kết nối kênh mở Cockpit Tools.'));
        return;
      }
      cockpitBtn.disabled = true;
      try {
        const r = await fn();
        toast((r && r.hint) || tx('Đã mở Cockpit Tools.', 'Đã mở Cockpit Tools.'));
      } catch (e) {
        toast(e.message || 'Không mở được Cockpit Tools');
      } finally {
        cockpitBtn.disabled = false;
      }
    });
  }
}

/* ---------- Parallel Setup & Isolated Profile Form (Zero BYOM) ---------- */
function setNickFormMode(mode) {
  const validModes = ['ag-profile', 'codex-home', 'ag-adc'];
  const m = validModes.includes(mode) ? mode : 'ag-profile';
  S.nickMode = m;
  document.querySelectorAll('.nick-mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.nickMode === m));
  const desc = $('#nf-desc');
  if (desc) desc.textContent = nickModeDesc(m);
  const agFields = $('#nf-fields-agprofile');
  const cxFields = $('#nf-fields-codex');
  const adcFields = $('#nf-fields-adc');
  if (agFields) agFields.hidden = m !== 'ag-profile';
  if (cxFields) cxFields.hidden = m !== 'codex-home';
  if (adcFields) adcFields.hidden = m !== 'ag-adc';
}

function nickQuotaSummary(n) {
  const v = cockpitNickView(n);
  const avail = v.availModels;
  const total = (n.models || []).length;
  const countText = `${avail.length}/${total} model`;
  if (n.loggedIn || v.cockpitReady) {
    return h(
      'div',
      { class: 'nick-quota' },
      v.planTier ? planBadgeEl(v.planTier) : null,
      h('span', {}, countText),
      quotaBar(v.readyQuotaPct),
      h('span', { class: 'mono' }, `${v.readyQuotaPct}%`)
    );
  }
  return h('div', { class: 'nick-quota' }, h('span', {}, tx('Chưa đăng nhập', 'Chưa đăng nhập')));
}

async function ensureAndOpenSlotNick(spec, btn) {
  if (btn) btn.disabled = true;
  try {
    let target = S.nicks.find((n) => n.id === spec.id);
    if (!target) {
      const cat = await callBridge('saveNick', spec);
      applyNickCatalog(cat);
      target = S.nicks.find((n) => n.id === spec.id) || spec;
    }
    const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
    const r = openFn ? await openFn(target.id) : null;
    toast((r && r.hint) || tx('Đã mở cửa sổ hồ sơ song song!', 'Đã mở cửa sổ tài khoản thứ 2.'));
    await refreshStatus();
    setTimeout(refreshStatus, 4500);
  } catch (e) {
    toast(e.message || 'Không khởi tạo được hồ sơ thứ 2');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderDualAccountsSection() {
  const summary = $('#nick-hub-summary');
  if (summary) {
    const readyCount = readyViewsMatchingThreshold(S.readyMinPct).length;
    summary.replaceChildren(
      badge(`${readyCount} nick đạt ngưỡng`, readyCount >= 2 ? 'ok' : readyCount ? 'warn' : 'bad'),
      badge(`${S.nicks.length} hồ sơ`, '')
    );
  }

  const dualEl = $('#dual-grid');
  if (!dualEl) return;

  // 1. Antigravity (Gemini · Claude) Dual Card
  const ag1 =
    S.nicks.find((n) => nickPlatformKey(n) === 'antigravity' && n.isCurrent) ||
    findNick('ag-default') || {
      id: 'ag-default',
      label: 'Antigravity #1 (Chính)',
      provider: 'antigravity',
      authMode: 'ag-default',
      loggedIn: false,
      canPin: false,
      models: [],
      availableModels: [],
    };
  const ag1View = cockpitNickView(ag1);
  const agProfile2 = S.nicks.find((n) => n.authMode === 'ag-profile' && n.id !== ag1.id && !n.cockpitAccountId) ||
    S.nicks.find((n) => n.authMode === 'ag-profile' && n.id !== ag1.id) ||
    null;
  const agAdc2 = S.nicks.find((n) => n.authMode === 'ag-adc') || null;
  const activeSlotMode = S.agSlot2Mode === 'ag-adc' ? 'ag-adc' : 'ag-profile';
  const activeAg2 = activeSlotMode === 'ag-adc' ? agAdc2 : agProfile2;
  const anyReadyAg2 = [agProfile2, agAdc2].find((n) => n && cockpitNickView(n).canAssignTask) || null;
  const bothAgReady = Boolean(ag1View.canAssignTask && anyReadyAg2);

  const ag1OpenBtn = h('button', { type: 'button', class: 'btn small' });
  setBtnContent(ag1OpenBtn, 'external', ag1.loggedIn ? tx('Mở cửa sổ AG #1', 'Mở AG #1') : tx('Đăng nhập AG #1', 'Đăng nhập AG #1'));
  ag1OpenBtn.addEventListener('click', () => handleOpenNick(ag1, ag1OpenBtn));

  let ag2ActionArea = null;
  if (activeSlotMode === 'ag-profile') {
    const targetNick = agProfile2 || {
      id: 'ag-slot-2',
      label: 'Antigravity #2 (Song song)',
      provider: 'antigravity',
      authMode: 'ag-profile',
    };
    const openBtn = h('button', { type: 'button', class: 'btn primary small' });
    setBtnContent(
      openBtn,
      'external',
      agProfile2 && agProfile2.loggedIn
        ? tx('Mở cửa sổ AG #2 (Song song)', 'Mở cửa sổ AG #2')
        : tx('Tạo & Mở cửa sổ AG #2 riêng', 'Mở & Đăng nhập AG #2')
    );
    openBtn.addEventListener('click', () => ensureAndOpenSlotNick(targetNick, openBtn));
    ag2ActionArea = h(
      'div',
      { class: 'slot-inline-form' },
      h(
        'div',
        { class: 'muted small' },
        tx(
          'Chạy cửa sổ Antigravity độc lập thứ 2 (--user-data-dir riêng) để đăng nhập Google Acc #2 song song với nick chính.',
          'Khởi chạy cửa sổ Antigravity độc lập thứ 2 để đăng nhập tài khoản Google phụ.'
        )
      ),
      agProfile2 ? nickQuotaSummary(agProfile2) : null,
      h('div', { class: 'row' }, openBtn)
    );
  } else {
    const projInput = h('input', {
      class: 'mono',
      value: (agAdc2 && agAdc2.gcpProject) || '',
      placeholder: 'VD: my-gcp-project-02',
    });
    const adcBtn = h('button', { type: 'button', class: 'btn primary small' });
    setBtnContent(adcBtn, 'bolt', tx('Lưu & Login Google ADC #2', 'Đăng nhập ADC #2'));
    adcBtn.addEventListener('click', async () => {
      const gcpProject = projInput.value.trim();
      if (!gcpProject || !/^[a-z0-9][a-z0-9.:_-]{1,80}$/i.test(gcpProject)) {
        toast(tx('Nhập GCP Project ID hợp lệ trước.', 'GCP Project ID không hợp lệ.'));
        projInput.focus();
        return;
      }
      await ensureAndOpenSlotNick(
        {
          id: (agAdc2 && agAdc2.id) || 'ag-adc-slot-2',
          label: 'Google Cloud ADC #2',
          provider: 'antigravity',
          authMode: 'ag-adc',
          gcpProject,
        },
        adcBtn
      );
    });
    ag2ActionArea = h(
      'div',
      { class: 'slot-inline-form' },
      h('div', { class: 'muted small' }, tx('Cô lập xác thực Google Cloud ADC theo GCP Project ID riêng.', 'Cô lập qua CLOUDSDK_CONFIG riêng.')),
      projInput,
      agAdc2 ? nickQuotaSummary(agAdc2) : null,
      h('div', { class: 'row' }, adcBtn)
    );
  }

  const agDualCard = h(
    'div',
    { class: 'dual-card p-gemini' },
    h(
      'div',
      { class: 'dual-card-head' },
      h('b', {}, 'Antigravity (Gemini · Claude) · 2 Cửa Sổ'),
      bothAgReady
        ? badge(tx('2/2 sẵn sàng', '2/2 sẵn sàng'), 'ok')
        : ag1View.canAssignTask
        ? badge(tx('1/2 sẵn sàng', '1/2 sẵn sàng'), 'warn')
        : badge(tx('0/2 sẵn sàng', 'chưa sẵn sàng'), 'bad')
    ),
    h(
      'div',
      { class: 'dual-slots' },
      h(
        'div',
        { class: 'dual-slot' },
        h(
          'div',
          { class: 'slot-top' },
          h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, ag1View.primaryTitle)),
          badge(ag1View.canAssignTask ? 'Đang bật' : 'Kiểm tra', ag1View.canAssignTask ? 'ok' : 'warn')
        ),
        h('div', { class: 'muted small' }, tx('Phiên Antigravity chính kết nối trực tiếp Cockpit Tools & Daemon.', 'Phiên Antigravity mặc định trên máy.')),
        h('div', { class: 'nick-meta' }, nickQuotaSummary(ag1), ag1OpenBtn)
      ),
      h(
        'div',
        { class: 'dual-slot' },
        h(
          'div',
          { class: 'slot-top' },
          h(
            'div',
            { class: 'slot-title' },
            h('span', { class: 'slot-num' }, 'ACC #2'),
            h('span', {}, activeAg2 ? cockpitNickView(activeAg2).primaryTitle : 'Hồ sơ Antigravity #2')
          ),
          activeAg2 && cockpitNickView(activeAg2).canAssignTask
            ? badge(tx('Sẵn sàng song song', 'Sẵn sàng'), 'ok')
            : badge(tx('Chọn chế độ bên dưới', 'Chưa cấu hình'), 'warn')
        ),
        h(
          'div',
          { class: 'slot-subtabs' },
          [
            ['ag-profile', tx('Cửa sổ AG #2 riêng', 'Cửa sổ AG #2')],
            ['ag-adc', 'Google Cloud ADC #2'],
          ].map(([mKey, mLbl]) =>
            h(
              'button',
              {
                type: 'button',
                class: `slot-tab ${activeSlotMode === mKey ? 'active' : ''}`,
                onclick: () => {
                  S.agSlot2Mode = mKey;
                  renderDualAccountsSection();
                },
              },
              mLbl
            )
          )
        ),
        ag2ActionArea
      )
    )
  );

  // 2. GPT · Codex Dual Card
  const cx1 =
    findNick('codex-default') ||
    S.nicks.find((n) => nickPlatformKey(n) === 'gpt' && n.authMode === 'codex-default') || {
      id: 'codex-default',
      label: 'GPT · Codex #1 (Chính)',
      provider: 'gpt',
      authMode: 'codex-default',
      loggedIn: Boolean(S.status && S.status.codex && S.status.codex.loggedIn),
      canPin: Boolean(S.status && S.status.codex && S.status.codex.loggedIn),
      models: [],
      availableModels: [],
    };
  const cx2 = S.nicks.find((n) => n.id === 'codex-slot-2') || S.nicks.find((n) => n.authMode === 'codex-home') || null;
  const cx1View = cockpitNickView(cx1);
  const cx2View = cx2 ? cockpitNickView(cx2) : null;
  const bothCxReady = Boolean(cx1View.canAssignTask && cx2View && cx2View.canAssignTask);

  const cx1Btn = h('button', { type: 'button', class: 'btn small' });
  setBtnContent(cx1Btn, 'external', cx1.loggedIn ? tx('Mở GPT · Codex #1', 'Mở GPT · Codex #1') : tx('Đăng nhập #1', 'Đăng nhập #1'));
  cx1Btn.addEventListener('click', () => handleOpenNick(cx1, cx1Btn));

  const cx2Spec = cx2 || {
    id: 'codex-slot-2',
    label: 'GPT · Codex #2 (Song song)',
    provider: 'gpt',
    authMode: 'codex-home',
  };
  const cx2Btn = h('button', { type: 'button', class: 'btn primary small' });
  setBtnContent(
    cx2Btn,
    'external',
    cx2 && cx2.loggedIn ? tx('Mở GPT · Codex #2', 'Mở GPT · Codex #2') : tx('Tạo & Đăng nhập GPT · Codex #2', 'Đăng nhập GPT · Codex #2')
  );
  cx2Btn.addEventListener('click', () => ensureAndOpenSlotNick(cx2Spec, cx2Btn));

  let cx2ActivateBtn = null;
  if (cx2 && cx2.loggedIn) {
    cx2ActivateBtn = h('button', { type: 'button', class: 'btn small' });
    setBtnContent(cx2ActivateBtn, 'bolt', tx('Kích hoạt làm mặc định', 'Kích hoạt'));
    cx2ActivateBtn.addEventListener('click', () => handleActivateNick(cx2, cx2ActivateBtn));
  }

  const cxDualCard = h(
    'div',
    { class: 'dual-card p-codex' },
    h(
      'div',
      { class: 'dual-card-head' },
      h('b', {}, 'GPT · Codex · 2 Hồ Sơ Song Song'),
      bothCxReady
        ? badge(tx('2/2 sẵn sàng', '2/2 sẵn sàng'), 'ok')
        : cx1View.canAssignTask || (cx2View && cx2View.canAssignTask)
        ? badge(tx('1/2 sẵn sàng', '1/2 sẵn sàng'), 'warn')
        : badge(tx('0/2 sẵn sàng', 'chưa sẵn sàng'), 'bad')
    ),
    h(
      'div',
      { class: 'dual-slots' },
      h(
        'div',
        { class: 'dual-slot' },
        h(
          'div',
          { class: 'slot-top' },
          h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, cx1View.primaryTitle || 'GPT · Codex #1')),
          badge(
            cx1View.canAssignTask ? tx('Sẵn sàng', 'Sẵn sàng') : cx1View.readyState === 'exhausted' ? 'Hết lượt 5h' : 'Chưa sẵn sàng',
            cx1View.canAssignTask ? 'ok' : 'warn'
          )
        ),
        h('div', { class: 'muted small' }, tx('Phiên ~/.codex gốc trên máy (dùng chung cho Codex CLI & MCP review).', 'Phiên đăng nhập GPT · Codex mặc định (~/.codex).')),
        h('div', { class: 'nick-meta' }, nickQuotaSummary(cx1), cx1Btn)
      ),
      h(
        'div',
        { class: 'dual-slot' },
        h(
          'div',
          { class: 'slot-top' },
          h(
            'div',
            { class: 'slot-title' },
            h('span', { class: 'slot-num' }, 'ACC #2'),
            h('span', {}, (cx2View && cx2View.primaryTitle) || 'GPT · Codex #2 (Cô lập)')
          ),
          cx2View && cx2View.canAssignTask
            ? badge(tx('Sẵn sàng song song', 'Sẵn sàng'), 'ok')
            : badge(tx('Chưa đăng nhập #2', 'Chưa đăng nhập'), 'warn')
        ),
        h(
          'div',
          { class: 'slot-inline-form' },
          h(
            'div',
            { class: 'muted small' },
            tx(
              'Cô lập bằng thư mục CODEX_HOME riêng (~/.agy-team/nicks/codex-slot-2) — chạy song song hoặc bấm Kích hoạt để đổi nhanh auth.json.',
              'Cô lập xác thực qua thư mục CODEX_HOME riêng để chạy song song.'
            )
          ),
          cx2 ? nickQuotaSummary(cx2) : null,
          h('div', { class: 'row wrap-row' }, cx2Btn, cx2ActivateBtn)
        )
      )
    )
  );

  dualEl.replaceChildren(agDualCard, cxDualCard);
}

async function handleDeleteNick(n, btn) {
  if (S.confirmDeleteNickId !== n.id) {
    S.confirmDeleteNickId = n.id;
    setBtnContent(btn, 'trash', 'Xoá?');
    btn.classList.add('confirming');
    clearTimeout(S.timers.deleteNickConfirm);
    S.timers.deleteNickConfirm = setTimeout(() => {
      if (S.confirmDeleteNickId === n.id) {
        S.confirmDeleteNickId = null;
        if (btn.isConnected) {
          btn.replaceChildren(iconSvg('trash'));
          btn.classList.remove('confirming');
        }
      }
    }, 3000);
    return;
  }
  S.confirmDeleteNickId = null;
  clearTimeout(S.timers.deleteNickConfirm);
  btn.disabled = true;
  try {
    const cat = await callBridge('deleteNick', n.id);
    applyNickCatalog(cat);
    syncAllViews();
    toast(tx(`Đã xoá hồ sơ "${n.label}".`, `Đã xoá hồ sơ "${n.label}"`));
  } catch (e) {
    toast(e.message || 'Không xoá được hồ sơ');
  } finally {
    btn.disabled = false;
  }
}

function initNickForm() {
  document.querySelectorAll('.nick-mode-btn').forEach((b) =>
    b.addEventListener('click', () => setNickFormMode(b.dataset.nickMode))
  );
  setNickFormMode(S.nickMode);

  const agBtn = $('#nf-agprofile-btn');
  if (agBtn) {
    agBtn.addEventListener('click', async () => {
      const labelInput = $('#nf-agprofile-label');
      const label = labelInput.value.trim();
      if (!label) {
        toast(tx('Đặt tên cho cửa sổ Antigravity phụ trước.', 'Nhập tên cửa sổ Antigravity riêng.'));
        labelInput.focus();
        return;
      }
      agBtn.disabled = true;
      try {
        const id = makeNickId('agwin', label);
        const cat = await callBridge('saveNick', { id, label, provider: 'antigravity', authMode: 'ag-profile' });
        applyNickCatalog(cat);
        labelInput.value = '';
        syncAllViews();
        const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
        const lr = openFn ? await openFn(id) : null;
        toast((lr && lr.hint) || 'Đã mở cửa sổ Antigravity độc lập.');
        await refreshStatus();
        setTimeout(refreshStatus, 4500);
      } catch (e) {
        toast(e.message || 'Không tạo được cửa sổ Antigravity riêng');
      } finally {
        agBtn.disabled = false;
      }
    });
  }

  const cxBtn = $('#nf-codex-btn');
  if (cxBtn) {
    cxBtn.addEventListener('click', async () => {
      const labelInput = $('#nf-codex-label');
      const label = labelInput.value.trim();
      if (!label) {
        toast(tx('Đặt tên cho hồ sơ GPT · Codex phụ trước.', 'Nhập tên hiển thị cho hồ sơ GPT · Codex.'));
        labelInput.focus();
        return;
      }
      cxBtn.disabled = true;
      try {
        const id = makeNickId('codex', label);
        const cat = await callBridge('saveNick', { id, label, provider: 'gpt', authMode: 'codex-home' });
        applyNickCatalog(cat);
        labelInput.value = '';
        syncAllViews();
        const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
        const lr = openFn ? await openFn(id) : null;
        toast((lr && lr.hint) || 'Đã tạo hồ sơ GPT · Codex cô lập và mở cửa sổ đăng nhập.');
        await refreshStatus();
        setTimeout(refreshStatus, 4000);
      } catch (e) {
        toast(e.message || 'Không tạo được hồ sơ GPT · Codex');
      } finally {
        cxBtn.disabled = false;
      }
    });
  }

  const adcBtn = $('#nf-adc-btn');
  if (adcBtn) {
    adcBtn.addEventListener('click', async () => {
      const labelInput = $('#nf-adc-label');
      const projInput = $('#nf-adc-project');
      const label = labelInput.value.trim();
      const gcpProject = projInput.value.trim();
      if (!label) {
        toast(tx('Đặt tên cho hồ sơ ADC trước.', 'Nhập tên hồ sơ Google Cloud ADC.'));
        labelInput.focus();
        return;
      }
      if (!gcpProject || !/^[a-z0-9][a-z0-9.:_-]{1,80}$/i.test(gcpProject)) {
        toast(tx('GCP Project ID chưa đúng định dạng.', 'Nhập GCP Project ID hợp lệ.'));
        projInput.focus();
        return;
      }
      adcBtn.disabled = true;
      try {
        const id = makeNickId('adc', label);
        const cat = await callBridge('saveNick', {
          id,
          label,
          provider: 'antigravity',
          authMode: 'ag-adc',
          gcpProject,
        });
        applyNickCatalog(cat);
        labelInput.value = '';
        projInput.value = '';
        syncAllViews();
        const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
        const lr = openFn ? await openFn(id) : null;
        toast((lr && lr.hint) || 'Đã tạo hồ sơ Google Cloud ADC.');
        await refreshStatus();
        setTimeout(refreshStatus, 4000);
      } catch (e) {
        toast(e.message || 'Không tạo được hồ sơ ADC');
      } finally {
        adcBtn.disabled = false;
      }
    });
  }
}

/* ---------- System Surface Cards (Clean: Antigravity, GPT · Codex, GitHub) ---------- */
function acctCard(provider, title, badgeEl, ...body) {
  return h('div', { class: `acct p-${provider}` }, h('div', { class: 'acct-title' }, h('b', {}, title), badgeEl), ...body);
}

function quotaLines(list) {
  if (!list.length) return h('div', { class: 'muted small' }, tx('Chưa có dữ liệu model.', 'Không có model trong snapshot.'));
  const groups = new Map();
  list.forEach((m) => {
    const key = `${m.quotaRemaining}|${m.quotaResets}|${m.weeklyRemaining}`;
    if (!groups.has(key)) groups.set(key, { ...m, names: [] });
    groups.get(key).names.push(m.displayName);
  });
  return h(
    'div',
    { class: 'lines' },
    [...groups.values()].flatMap((g) => [
      h(
        'div',
        { class: 'line' },
        h('span', { class: 'grow', title: g.names.join(', ') }, `${g.names.length} model · 5h`),
        quotaBar(g.quotaPercent),
        h('span', {}, g.quotaRemaining || (g.quotaPercent != null ? `${g.quotaPercent}%` : '—')),
        h('span', { class: 'muted small' }, g.quotaRemaining ? fmtReset(g.quotaResets) : '')
      ),
      g.weeklyRemaining
        ? h(
            'div',
            { class: 'line' },
            h('span', { class: 'grow muted' }, 'tuần'),
            quotaBar(g.weeklyPercent),
            h('span', {}, g.weeklyRemaining),
            h('span', { class: 'muted small' }, fmtReset(g.weeklyResets))
          )
        : null,
    ])
  );
}

function studioSurfaceItem({ icon, title, subtitle, loggedIn, statusText, btnIcon, btnLabel, btnTitle, onAction }) {
  const stateBadge = badge(
    statusText || (loggedIn ? tx('Đã đăng nhập', 'Đã đăng nhập') : tx('Chưa đăng nhập', 'Chưa đăng nhập')),
    loggedIn ? 'ok' : 'warn'
  );
  const actBtn = h('button', {
    type: 'button',
    class: 'btn small surface-open-btn',
    title: btnTitle || btnLabel,
  });
  setBtnContent(actBtn, btnIcon || 'external', btnLabel);
  actBtn.addEventListener('click', () => onAction(actBtn));
  return h(
    'div',
    { class: `surface ${loggedIn ? 'done' : ''}`.trim() },
    h(
      'div',
      { class: 'surface-info' },
      h(
        'div',
        { class: 'surface-head-row' },
        iconSvg(icon || 'bolt', 'surface-ic', 14),
        h('span', { class: 'surface-label' }, title),
        stateBadge
      ),
      h('div', { class: 'surface-sub', title: subtitle }, subtitle)
    ),
    actBtn
  );
}

async function callSurfaceLoginBtn(provider, key, info, btn, fallbackToast) {
  if (btn) btn.disabled = true;
  try {
    const r = await callBridge('surfaceLogin', provider, key, info || {});
    toast((r && r.hint) || fallbackToast || 'Đã mở bề mặt thực thi');
  } catch (e) {
    toast(e.message || 'Không mở được bề mặt');
  } finally {
    if (btn) btn.disabled = false;
    setTimeout(refreshStatus, 3500);
  }
}

async function renderAccounts() {
  const timeEl = $('#models-time');
  if (timeEl) {
    timeEl.textContent = S.capturedAt
      ? `${tx('Lần làm mới:', 'Cập nhật lúc:')} ${fmtDateTimeCockpit(S.capturedAt)}`
      : tx('Chưa có mốc làm mới hạn mức', 'Chưa có dữ liệu hạn mức');
  }
  renderCockpitOverview();
  renderDualAccountsSection();

  const st = S.status;
  const grid = $('#acct-grid');
  if (!grid) return;
  if (!st) {
    grid.replaceChildren(h('div', { class: 'muted' }, tx('Đang quét trạng thái môi trường...', 'Đang kiểm tra...')));
    return;
  }
  const sf = st.surfaces || {};
  const agSf = sf.antigravity || {};
  const cxSf = sf.codex || {};
  const ghSf = sf.github || {};
  const gemModels = S.models.filter((m) => !isLegacyRemovedModel(m) && providerOf(m.id) === 'gemini');
  const claudeModels = S.models.filter((m) => !isLegacyRemovedModel(m) && providerOf(m.id) === 'claude');
  const allDone = (o) => o && o.ide && o.agent && o.cli;
  const anyDone = (o) => o && (o.ide || o.agent || o.cli);
  const headBadge = (o) =>
    allDone(o)
      ? badge(tx('Đủ 3 bề mặt', 'Đủ 3 bề mặt'), 'ok')
      : anyDone(o)
      ? badge(tx('Đã kết nối', 'Đã kết nối'), 'ok')
      : badge(tx('Chưa đăng nhập', 'Chưa đăng nhập'), 'bad');

  const agAgentLogged = Boolean(agSf.agent || S.ag.connected);
  const agIdeLogged = Boolean(agSf.ide);
  const agCliLogged = Boolean(agSf.cli);
  const agCliSubtitle = agSf.cliVersion
    ? `agy Terminal · ${agSf.cliVersion}`
    : agSf.cliInstalled === false
    ? tx('agy Terminal · Chưa thấy CLI trong PATH', 'agy Terminal · Chưa cài CLI')
    : 'agy Terminal · Console thực thi độc lập';

  const agSurfacesList = h(
    'div',
    { class: 'surfaces' },
    studioSurfaceItem({
      icon: 'bolt',
      title: 'AG Agent gốc',
      subtitle:
        agSf.agentInstalled === false
          ? 'Antigravity App · Chưa thấy bộ cài'
          : S.ag.connected
          ? 'Antigravity App · Daemon trực tiếp'
          : 'Antigravity App (Desktop 2.0)',
      loggedIn: agAgentLogged,
      btnIcon: 'external',
      btnLabel: tx('Mở AG Agent gốc', 'Mở AG Agent gốc'),
      btnTitle: 'Mở & đưa lên tiền cảnh ứng dụng AG Agent gốc (Antigravity 2.0)',
      onAction: (btn) => launchAgAgent({}, btn),
    }),
    studioSurfaceItem({
      icon: 'code',
      title: 'AG IDE',
      subtitle:
        agSf.ideInstalled === false
          ? 'Antigravity IDE · Chưa thấy bộ cài'
          : 'Antigravity IDE · Môi trường code gốc',
      loggedIn: agIdeLogged,
      btnIcon: 'external',
      btnLabel: tx('Mở AG IDE', 'Mở AG IDE'),
      btnTitle: 'Mở & đưa lên tiền cảnh Antigravity IDE',
      onAction: (btn) => launchAgIde('', btn),
    }),
    studioSurfaceItem({
      icon: 'terminal',
      title: 'AG CLI',
      subtitle: agCliSubtitle,
      loggedIn: agCliLogged,
      btnIcon: 'terminal',
      btnLabel: tx('>_ Mở AG CLI', '>_ Mở AG CLI'),
      btnTitle: 'Mở cửa sổ dòng lệnh agy thực thi độc lập',
      onAction: (btn) => launchAgCli('', btn),
    })
  );

  const agCard = acctCard(
    'gemini',
    'Antigravity (Gemini · Claude)',
    headBadge({ ide: agIdeLogged, agent: agAgentLogged, cli: agCliLogged }),
    agSurfacesList,
    h('div', { class: 'small muted' }, tx('Hạn mức Gemini & Claude trên phiên đang kích hoạt', 'Hạn mức trên phiên chính')),
    quotaLines([...gemModels, ...claudeModels])
  );

  const cx = st.codex || {};
  const codexMcp = st.codexMcp || {};
  const cxCliLogged = Boolean(cxSf.cli || cx.loggedIn);
  const cxIdeLogged = Boolean(cxSf.ide);
  const codexSurfacesList = h(
    'div',
    { class: 'surfaces' },
    studioSurfaceItem({
      icon: 'terminal',
      title: 'Codex CLI',
      subtitle: cx.version ? `codex Terminal · ${cx.version}` : 'codex Terminal (~/.codex)',
      loggedIn: cxCliLogged,
      btnIcon: 'terminal',
      btnLabel: tx('Mở Codex CLI', 'Mở Codex CLI'),
      btnTitle: 'Mở hoặc đăng nhập lại Codex CLI',
      onAction: (btn) =>
        callSurfaceLoginBtn('codex', 'cli', { forceRelogin: cxCliLogged }, btn, 'Đã mở cửa sổ Codex CLI'),
    }),
    studioSurfaceItem({
      icon: 'code',
      title: 'IDE Extension',
      subtitle: cxSf.ideInstalled
        ? 'Tiện ích mở rộng GPT · Codex đã cài trên IDE'
        : 'Tiện ích mở rộng GPT · Codex cho IDE',
      loggedIn: cxIdeLogged,
      btnIcon: 'external',
      btnLabel: tx('IDE Extension', 'IDE Extension'),
      btnTitle: 'Mở & kiểm tra tiện ích GPT · Codex trên IDE',
      onAction: (btn) =>
        callSurfaceLoginBtn(
          'codex',
          'ide',
          { ideInstalled: Boolean(cxSf.ideInstalled), forceRelogin: cxIdeLogged },
          btn,
          'Đã mở kiểm tra IDE Extension'
        ),
    }),
    studioSurfaceItem({
      icon: 'bolt',
      title: 'Codex MCP Review',
      subtitle: codexMcp.ok
        ? `Tích hợp sẵn ${codexMcp.toolCount} tool review trong Antigravity`
        : 'Tự động review nhánh sau khi đội Agent ghép code',
      loggedIn: Boolean(codexMcp.ok),
      statusText: codexMcp.ok ? `${codexMcp.toolCount} tool sẵn sàng` : 'Chưa bật',
      btnIcon: 'refresh',
      btnLabel: tx('Kiểm tra MCP', 'Kiểm tra MCP'),
      btnTitle: 'Làm mới trạng thái kết nối Codex MCP',
      onAction: async (btn) => {
        if (btn) btn.disabled = true;
        try {
          await refreshStatus();
          toast(
            codexMcp.ok
              ? tx(`Codex MCP đang hoạt động (${codexMcp.toolCount} tool)!`, 'Codex MCP sẵn sàng.')
              : tx('Đã quét lại trạng thái Codex MCP.', 'Đã kiểm tra lại trạng thái MCP.')
          );
        } finally {
          if (btn) btn.disabled = false;
        }
      },
    })
  );

  const codexCard = acctCard(
    'codex',
    'GPT · Codex (CLI & MCP)',
    cxCliLogged && cxIdeLogged
      ? badge(tx('Đã kết nối', 'Đã kết nối'), 'ok')
      : cxCliLogged || cxIdeLogged || codexMcp.ok
      ? badge(tx('Sẵn sàng', 'Sẵn sàng'), 'ok')
      : badge(tx('Chưa đăng nhập', 'Chưa đăng nhập'), 'bad'),
    codexSurfacesList
  );

  const gh = st.gh || {};
  const ghCliLogged = Boolean(gh.loggedIn || ghSf.cli);
  const ghIdeLogged = Boolean(ghSf.ide);
  const ghSurfacesList = h(
    'div',
    { class: 'surfaces' },
    studioSurfaceItem({
      icon: 'terminal',
      title: 'GitHub CLI (gh)',
      subtitle:
        gh.loggedIn && gh.account
          ? `Tài khoản xác thực: ${gh.account}`
          : 'Xác thực gh auth cho đồng bộ nhánh, PR & Release',
      loggedIn: ghCliLogged,
      btnIcon: 'terminal',
      btnLabel: tx('Đăng nhập / Kiểm tra GitHub', 'Đăng nhập / Kiểm tra GitHub'),
      btnTitle: 'Mở đăng nhập hoặc kiểm tra phiên GitHub CLI trên máy',
      onAction: (btn) =>
        callSurfaceLoginBtn('github', 'cli', { forceRelogin: ghCliLogged }, btn, 'Đã mở kiểm tra GitHub CLI'),
    }),
    studioSurfaceItem({
      icon: 'code',
      title: 'Git trên IDE',
      subtitle: 'Xác thực Git Credential khi kéo / đẩy mã nguồn trên IDE',
      loggedIn: ghIdeLogged,
      btnIcon: 'external',
      btnLabel: tx('Kiểm tra Git IDE', 'Kiểm tra Git IDE'),
      btnTitle: 'Kiểm tra kết nối Git trên IDE',
      onAction: (btn) =>
        callSurfaceLoginBtn('github', 'ide', { forceRelogin: ghIdeLogged }, btn, 'Đã mở kiểm tra Git trên IDE'),
    })
  );

  const ghCard = acctCard(
    'github',
    'GitHub CLI',
    gh.loggedIn ? badge(gh.account || 'đã đăng nhập', 'ok') : headBadge(ghSf),
    ghSurfacesList,
    h(
      'div',
      { class: 'muted small' },
      gh.loggedIn
        ? tx('Đã kết nối GitHub CLI — sẵn sàng đồng bộ nhánh & PR.', 'GitHub CLI đã kết nối.')
        : tx('Bấm "Đăng nhập / Kiểm tra GitHub" để kết nối gh CLI trên máy.', 'Bấm nút trên để đăng nhập GitHub CLI.')
    )
  );

  grid.replaceChildren(agCard, codexCard, ghCard);
}

async function runAction(fn, okMsg) {
  if (!fn) return;
  try {
    await fn();
    toast(okMsg);
  } catch (e) {
    toast(e.message);
  }
}

async function refreshModels() {
  const btn = $('#btn-refresh-models');
  if (btn) btn.disabled = true;
  try {
    const r = await callBridge('refreshModelsLive');
    toast(tx(`Đã làm mới hạn mức (${r.count} model sẵn sàng)!`, `Đã cập nhật lượt dùng (${r.count} model)`));
  } catch (e) {
    try {
      const fallbackPrompt = await callBridge('refreshModelsPrompt');
      await writeClipboardReliable(fallbackPrompt);
      toast(tx(`Không quét trực tiếp được (${e.message}), đã copy prompt nhờ AG quét giúp.`, 'Đã copy prompt cập nhật model.'));
    } catch {
      toast(e.message || 'Không làm mới được hạn mức');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
  await refreshStatus();
}

/* ---------- Theme Picker ---------- */
const THEME_MODES = [
  ['midnight', 'Đêm xanh'],
  ['dark', 'Tối than'],
  ['forest', 'Rừng trầm'],
  ['light', 'Sáng'],
];
const THEME_ACCENTS = [
  ['blue', 'Xanh biển'],
  ['violet', 'Tím neon'],
  ['teal', 'Ngọc lục'],
  ['orange', 'Cam hổ phách'],
  ['pink', 'Hồng đào'],
  ['gold', 'Vàng kim'],
];

function applyTheme(mode, accent) {
  const m = THEME_MODES.some(([k]) => k === mode) ? mode : 'midnight';
  const a = THEME_ACCENTS.some(([k]) => k === accent) ? accent : 'blue';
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

function initThemePicker() {
  let mode = 'midnight';
  let accent = 'blue';
  try {
    mode = localStorage.getItem('agy_theme_mode') || mode;
    accent = localStorage.getItem('agy_theme_accent') || accent;
  } catch {
    // ignore
  }
  $('#theme-modes').replaceChildren(
    ...THEME_MODES.map(([k, label]) =>
      h('button', { type: 'button', class: `mode-btn mb-${k}`, 'data-mode': k, onclick: () => applyTheme(k, document.documentElement.dataset.accent) }, label)
    )
  );
  $('#theme-accents').replaceChildren(
    ...THEME_ACCENTS.map(([k, label]) =>
      h('button', { type: 'button', class: `swatch sw-${k}`, 'data-accent': k, title: label, onclick: () => applyTheme(document.documentElement.dataset.mode, k) })
    )
  );
  applyTheme(mode, accent);
  const pop = $('#theme-pop');
  const setPop = (open) => {
    pop.hidden = !open;
    if (S.view === 'office') {
      const hideFn = getBridgeFn('officeHide');
      if (open && hideFn) hideFn();
      else if (S.office && S.office.running && $('#drawer-backdrop').hidden) placeOffice();
    }
  };
  closeThemePop = () => {
    if (!pop.hidden) {
      setPop(false);
      const themeBtn = $('#btn-theme');
      if (isElementVisible(themeBtn)) themeBtn.focus({ preventScroll: true });
    }
  };
  $('#btn-theme').addEventListener('click', (e) => {
    e.stopPropagation();
    setPop(pop.hidden);
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => {
    if (!pop.hidden) setPop(false);
  });
}

/* ---------- Data Loading & Init ---------- */
async function loadTasks() {
  const list = await callBridge('listTasks');
  S.tasks = Array.isArray(list) ? list : [];
  renderTopbarState();
  renderBoard();
}

async function refreshStatus() {
  try {
    const agFn = getBridgeFn('agInfo');
    const [st, agInfo] = await Promise.all([
      callBridge('statusAll'),
      agFn ? agFn().catch(() => null) : Promise.resolve(null),
    ]);
    S.status = st;
    if (agInfo && typeof agInfo === 'object') {
      S.ag = agInfo;
    }
    const m = await callBridge('loadModels', { byom: st ? st.byomAccounts : undefined });
    S.models = Array.isArray(m && m.models) ? m.models.filter((x) => !isLegacyRemovedModel(x)) : [];
    S.available = Array.isArray(m && m.available) ? m.available.filter((x) => !isLegacyRemovedModel(x)) : [];
    S.capturedAt = (m && m.capturedAt) || S.capturedAt;
    await loadNickCatalog();
    syncAllViews();
    if (S.view === 'accounts') {
      await renderAccounts();
    }
  } catch {
    // ignore transient status errors
  }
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

  document.querySelectorAll('.tab-btn').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.view !== S.view && !$('#drawer-backdrop').hidden && !confirmDiscardIfDirty()) return;
      view(b.dataset.view);
    })
  );

  const topActiveNickBtn = $('#top-active-nick');
  if (topActiveNickBtn) {
    topActiveNickBtn.addEventListener('click', () => {
      if (!$('#drawer-backdrop').hidden && !confirmDiscardIfDirty()) return;
      view('accounts');
      const currentCard = document.querySelector('.ck-card.is-current') || $('#ck-ready-banner');
      if (currentCard) {
        currentCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }

  const topAgAgentBtn = $('#top-open-ag-agent');
  if (topAgAgentBtn) {
    topAgAgentBtn.addEventListener('click', () => launchAgAgent({}, topAgAgentBtn));
  }
  const topAgIdeBtn = $('#top-open-ag-ide');
  if (topAgIdeBtn) {
    topAgIdeBtn.addEventListener('click', () => launchAgIde(activeProjectDirContext() || '', topAgIdeBtn));
  }
  const topAgCliBtn = $('#top-open-ag-cli');
  if (topAgCliBtn) {
    topAgCliBtn.addEventListener('click', () => launchAgCli(activeProjectDirContext() || '', topAgCliBtn));
  }

  $('#btn-lang').addEventListener('click', () => {
    setLang(S.lang === 'genz' ? 'std' : 'genz');
    toast(S.lang === 'genz' ? 'Đã bật bản Việt hoá phong cách GenZ!' : 'Đã chuyển về câu chữ tiêu chuẩn.');
  });

  $('#btn-new').addEventListener('click', () => {
    if (!confirmDiscardIfDirty()) return;
    const hideFn = getBridgeFn('officeHide');
    if (hideFn) hideFn();
    view('board');
    openDrawer(null);
  });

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
  document.addEventListener('keydown', (e) => {
    const themePop = $('#theme-pop');
    const drawer = $('#drawer');
    if (e.key === 'Escape') {
      if (themePop && !themePop.hidden) {
        e.preventDefault();
        if (typeof closeThemePop === 'function') closeThemePop();
        else themePop.hidden = true;
        return;
      }
      if (drawer && !drawer.hidden) {
        e.preventDefault();
        if (!confirmDiscardIfDirty()) return;
        closeDrawer();
      }
      return;
    }
    if (e.key === 'Tab' && drawer && !drawer.hidden) {
      const focusables = getDrawerFocusableElements(drawer);
      if (!focusables.length) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !drawer.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !drawer.contains(active)) {
        e.preventDefault();
        first.focus();
      }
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
      loadAgConversations(dir);
    }
    toast(tx('Đã trỏ về folder conversations hiện tại của Antigravity!', 'Đã đặt về thư mục conversations của Antigravity.'));
  });

  $('#d-pick').addEventListener('click', async () => {
    const p = await callBridge('chooseProject', $('#d-project').value);
    if (p && p !== $('#d-project').value) {
      $('#d-project').value = p;
      if (S.current) S.current.project = p;
      setDirty(true);
      loadAgConversations(p);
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
      await loadAgConversations(picked.project);
      renderConvSelector();
      syncDispatchButtonLabel();
      setupChat();
      toast(tx(`Đã chọn phiên chat AG (${picked.conversationId.slice(0, 8)})!`, 'Đã chọn cuộc trò chuyện Antigravity.'));
    }
  });

  $('#d-mode-new').addEventListener('click', () => setChatMode('new'));
  $('#d-mode-existing').addEventListener('click', () => setChatMode('existing'));
  $('#d-refresh-convs').addEventListener('click', async () => {
    await loadAgConversations(S.current ? S.current.project : undefined);
    toast(tx(`Đã làm mới folder conversations (${S.agConvs.length} phiên chat).`, `Đã làm mới (${S.agConvs.length} phiên chat).`));
  });
  $('#d-open-ag').addEventListener('click', () => {
    launchAgAgent({}, $('#d-open-ag'));
  });
  const dOpenIdeBtn = $('#d-open-ide');
  if (dOpenIdeBtn) {
    dOpenIdeBtn.addEventListener('click', () => {
      const pVal = $('#d-project') ? $('#d-project').value : '';
      launchAgIde(pVal, dOpenIdeBtn);
    });
  }
  const dOpenCliBtn = $('#d-open-cli');
  if (dOpenCliBtn) {
    dOpenCliBtn.addEventListener('click', () => {
      const pVal = $('#d-project') ? $('#d-project').value : '';
      launchAgCli(pVal, dOpenCliBtn);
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

  $('#btn-refresh-models').addEventListener('click', refreshModels);
  if ($('#btn-overlay')) {
    $('#btn-overlay').addEventListener('click', toggleLiveOverlay);
  }
  const onOverlayFn = getBridgeFn('onOverlayChanged');
  if (onOverlayFn) {
    onOverlayFn((st) => {
      S.overlay = st || { enabled: false, visible: false };
      syncOverlayBtn();
    });
  }
  const overlayStatusFn = getBridgeFn('overlayStatus');
  if (overlayStatusFn) {
    overlayStatusFn()
      .then((st) => {
        S.overlay = st || { enabled: false, visible: false };
        syncOverlayBtn();
      })
      .catch(() => {});
  }

  $('#office-toggle').addEventListener('click', toggleOffice);
  if ($('#office-lowlag-btn')) {
    $('#office-lowlag-btn').addEventListener('click', toggleOfficeLowLag);
  }
  $('#office-mouse-btn').addEventListener('click', toggleOfficeMouseMode);
  $('#office-reload').addEventListener('click', () => callBridge('officeReload'));
  $('#office-ext').addEventListener('click', () => callBridge('officeOpenExternal'));
  $('#office-pw').addEventListener('click', async () =>
    toast((await callBridge('officeCopyPassword')) ? tx('Đã copy pass văn phòng!', 'Đã copy mật khẩu văn phòng') : 'Chưa có mật khẩu')
  );
  $('#office-floor-btn').addEventListener('click', async () => {
    const f = await callBridge('officeChooseFloor');
    if (f) {
      toast(tx('Đã đổi floor. Tắt rồi bật lại văn phòng để nhận diện.', 'Đã đổi floor. Khởi động lại văn phòng để áp dụng.'));
      enterOffice();
    }
  });

  window.addEventListener('resize', () => {
    if (!$('#drawer-backdrop').hidden) {
      applyDrawerSize(S.drawerSize.width, S.drawerSize.height, { preset: S.drawerSize.preset, save: false });
    }
    if (S.view === 'office' && S.office && S.office.running && $('#drawer-backdrop').hidden && $('#theme-pop').hidden) {
      placeOffice();
    }
  });

  initThemePicker();
  initDrawerResize();
  initBoardControls();
  initCockpitToolbar();
  initNickForm();
  applyLangUI();
  view('board');

  const agInfoFn = getBridgeFn('agInfo');
  if (agInfoFn) {
    S.ag = (await agInfoFn().catch(() => S.ag)) || S.ag;
  }
  updateConnLabel();
  await Promise.all([loadTasks(), loadAgConversations(S.ag.conversationsDir), refreshStatus()]);
  window.__agyInitReady = true;
  try {
    await callBridge('refreshModelsLive');
    await refreshStatus();
  } catch {
    // keep cached models snapshot
  }
  setInterval(refreshStatus, 60000);
  setInterval(() => callBridge('refreshModelsLive').then(refreshStatus).catch(() => {}), 120000);
}

window.__ui = {
  view,
  setTheme: applyTheme,
  setLang,
  openThemePicker: (open = true) => {
    $('#theme-pop').hidden = !open;
  },
  openFirstTask: () => {
    const t = S.tasks.find((x) => x.conversationId) || S.tasks[0];
    if (t) openDrawer(t.id);
    else openDrawer(null);
  },
  openNewTaskWithNick: (nickId) => openTaskWithNick(nickId),
  setDrawerSize: (w, h) => setDrawerSizeAndMeasure(w, h),
  copyCurrentPrompt: () => copyPrompt(),
};

init();
