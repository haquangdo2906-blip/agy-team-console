'use strict';

/* global api */ // exposed by preload via contextBridge as window.api
const $ = (s) => document.querySelector(s);

const DRAWER_PRESETS = {
  compact: { width: 660, height: 580 },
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
  presets: null,
  presetsPromise: null,
  capturedAt: null,
  status: null,
  ag: { connected: false, conversationsDir: '' },
  agConvs: [],
  office: null,
  current: null,
  drawerToken: 0,
  editRev: 0,
  dirty: false,
  dispatching: false,
  saving: false,
  confirmDeleteId: null,
  confirmDeleteNickId: null,
  nickMode: 'codex-home',
  agSlot2Mode: 'ag-profile',
  acctSearch: '',
  acctPlatform: 'all',
  acctStateFilter: 'all',
  acctSort: 'quota',
  drawerSize: { width: 840, height: 680, preset: 'medium' },
  tileScale: 240,
  overlay: { enabled: false, visible: false },
  lastSeq: 0,
  chatPollToken: 0,
  timers: {},
};

const tx = (genz, std) => (S.lang === 'genz' ? genz : std);

const PROVIDER = { gpt: 'GPT', gemini: 'Gemini', claude: 'Claude', other: 'Khác' };
const NICK_PROVIDER_LABEL = {
  antigravity: 'Antigravity',
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  codex: 'Codex',
  gpt: 'ChatGPT',
  gemini: 'Antigravity',
  other: 'Khác',
};
const DEFAULT_PRESETS = ['gemini', 'anthropic', 'openai', 'openrouter', 'deepseek', 'groq', 'together', 'fireworks', 'qwen', 'zai', 'kimi'];
const DEFAULT_VERIFY_URL = 'https://accounts.google.com/AccountChooser';

function nickModeDesc(mode) {
  switch (mode) {
    case 'codex-home':
      return tx(
        'Tạo thêm nick Codex cô lập hoàn toàn qua CODEX_HOME riêng, chạy song song không đụng hàng.',
        'Tạo hồ sơ Codex độc lập cô lập qua CODEX_HOME riêng để chạy song song.'
      );
    case 'ag-profile':
      return tx(
        'Mở một cửa sổ Antigravity độc lập (--user-data-dir riêng) để login Google acc khác và chạy song song.',
        'Tạo cửa sổ Antigravity độc lập với thư mục dữ liệu riêng để đăng nhập tài khoản Google phụ.'
      );
    case 'byom-api':
      return tx(
        'Gắn API Key riêng (Gemini, Claude, OpenAI, OpenRouter...) qua route độc lập trên agy-byom.',
        'Thêm nick dùng API Key riêng qua route độc lập trên gateway agy-byom.'
      );
    case 'ag-adc':
      return tx(
        'Cô lập xác thực Google Cloud ADC và hạn mức theo GCP Project riêng (cần cài sẵn gcloud).',
        'Cô lập xác thực Google Cloud ADC theo GCP Project riêng.'
      );
    case 'byom-chatgpt':
      return tx(
        'Nạp thêm nick ChatGPT vào pool agy-byom để đảo nhanh nick đang dùng cho hệ thống.',
        'Thêm tài khoản ChatGPT vào pool agy-byom.'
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

function providerCssVar(key) {
  switch (String(key || '').toLowerCase()) {
    case 'gemini':
    case 'antigravity':
      return 'var(--gemini)';
    case 'codex':
      return 'var(--codex)';
    case 'gpt':
    case 'chatgpt':
      return 'var(--gpt)';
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
    if (m.includes('codex')) return 'codex';
    if (m.includes('claude') || m.includes('opus') || m.includes('sonnet')) return 'claude';
    if (m.includes('gpt')) return nick && nickPlatformKey(nick) === 'codex' ? 'codex' : 'chatgpt';
    if (m.includes('gemini')) return 'antigravity';
  }
  if (nick) return nickPlatformKey(nick);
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
    if (w === 'codex') return 'CX';
    if (w === 'antigravity') return 'AG';
    if (w === 'chatgpt') return 'GP';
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

function providerOf(id) {
  const s = String(id || '').toLowerCase();
  if (s.includes('gpt') || s.includes('codex')) return 'gpt';
  if (s.includes('gemini')) return 'gemini';
  if (s.includes('claude') || s.includes('opus') || s.includes('sonnet')) return 'claude';
  return 'other';
}

function nickPlatformKey(nick) {
  if (!nick) return 'other';
  if (nick.authMode === 'codex-home' || nick.authMode === 'codex-default' || nick.provider === 'codex') return 'codex';
  if (nick.provider === 'chatgpt' || nick.provider === 'gpt') return 'chatgpt';
  if (nick.provider === 'claude') return 'claude';
  if (nick.provider === 'antigravity' || nick.provider === 'gemini') return 'antigravity';
  return 'other';
}

function nickProviderLabel(p, authMode = '') {
  if (authMode === 'codex-home' || authMode === 'codex-default') return 'Codex';
  return NICK_PROVIDER_LABEL[p] || p || 'Khác';
}

function nickColorKey(nick) {
  if (!nick) return 'other';
  if (nick.authMode === 'codex-home' || nick.authMode === 'codex-default' || nick.provider === 'codex') return 'codex';
  if (nick.provider === 'chatgpt' || nick.provider === 'gpt') return 'gpt';
  if (nick.provider === 'claude') return 'claude';
  if (nick.provider === 'antigravity' || nick.provider === 'gemini') return 'gemini';
  return 'other';
}

function modelInfo(id) {
  return S.models.find((m) => m.id === id) || null;
}

function findNick(nickId) {
  if (!nickId) return null;
  return S.nicks.find((n) => n.id === nickId) || null;
}

function nickAvailableModels(nick) {
  if (!nick) return [];
  if (Array.isArray(nick.availableModels)) return nick.availableModels;
  if (!nick.loggedIn || !nick.canPin) return [];
  return (nick.models || []).filter(
    (m) => (m.quotaPercent == null || m.quotaPercent > 0) && (m.weeklyPercent == null || m.weeklyPercent > 0)
  );
}

function isNickReady(nick) {
  if (!nick) return false;
  if (typeof nick.isReady === 'boolean') return nick.isReady;
  if (nick.readyState && nick.readyState !== 'ready') return false;
  return Boolean(nick.loggedIn && nick.canPin);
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

function bestNickForModel(modelId) {
  if (!modelId) return '';
  const pinnable = pinnableNicks();
  const availOwners = pinnable.filter((n) => nickAvailableModels(n).some((m) => m.id === modelId));
  if (availOwners.length === 1) return availOwners[0].id;
  if (availOwners.length > 1) {
    const preferred =
      availOwners.find((n) => n.isCurrent) ||
      availOwners.find((n) => n.id === 'ag-default') ||
      availOwners.find((n) => n.pinReason && n.pinReason.includes('active')) ||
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
  const pinnable = pinnableNicks();
  const excluded = new Set(excludeNickIds.filter(Boolean));
  const unusedWithQuota = pinnable.find((n) => !excluded.has(n.id) && nickAvailableModels(n).length > 0);
  if (unusedWithQuota) return unusedWithQuota.id;
  const withQuota = pinnable.find((n) => nickAvailableModels(n).length > 0);
  if (withQuota) return withQuota.id;
  return pinnable[0] ? pinnable[0].id : '';
}

function defaultModelForNick(nickId) {
  const nick = findNick(nickId);
  const avail = nickAvailableModels(nick);
  if (!avail.length) return '';
  const withPct = avail.filter((m) => m.quotaPercent != null && Number.isFinite(Number(m.quotaPercent)));
  if (withPct.length) {
    const best = [...withPct].sort((a, b) => Number(b.quotaPercent) - Number(a.quotaPercent))[0];
    if (best) return best.id;
  }
  return avail[0].id;
}

function pinModeShort(nick) {
  if (!nick) return '';
  switch (nick.authMode) {
    case 'codex-default':
      return 'Codex #1 (~/.codex)';
    case 'codex-home':
      return 'CODEX_HOME riêng';
    case 'ag-profile':
      return 'Cửa sổ AG riêng';
    case 'byom-chatgpt':
      return nick.pinReason && nick.pinReason.includes('active') ? 'Pool đang active' : 'Pool agy-byom';
    case 'byom-api':
      return 'Route key riêng';
    case 'ag-adc':
      return 'ADC · GCP riêng';
    case 'ag-default':
      return 'AG #1 chính';
    case 'ag-windows-user':
      return 'Chung keyring';
    default:
      return nick.authMode || 'Mặc định';
  }
}

function authModeReadable(mode) {
  switch (mode) {
    case 'ag-default':
      return 'AG Chính';
    case 'ag-profile':
      return 'Cửa sổ AG riêng';
    case 'ag-adc':
      return 'Google ADC';
    case 'byom-api':
      return 'API Key';
    case 'byom-chatgpt':
      return 'Pool GPT';
    case 'codex-default':
      return 'Codex Chính';
    case 'codex-home':
      return 'Codex Độc lập';
    default:
      return mode || 'Khác';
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
  }, 3000);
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

/* ---------- Cockpit Nick Normalization & Fallback Synthesis ---------- */
function synthesizeQuotaGridFromModels(n) {
  const models = Array.isArray(n && n.models) ? n.models : [];
  const hasPct = models.some(
    (m) =>
      (m.quotaPercent !== null && m.quotaPercent !== undefined && Number.isFinite(Number(m.quotaPercent))) ||
      (m.weeklyPercent !== null && m.weeklyPercent !== undefined && Number.isFinite(Number(m.weeklyPercent)))
  );
  if (!hasPct) return null;

  const platform = nickPlatformKey(n);
  if (platform === 'codex') {
    const sample = models.find((m) => m.quotaPercent != null || m.weeklyPercent != null) || models[0];
    return [
      {
        key: 'codex-5h',
        label: 'Codex · 5h',
        pct: sample && sample.quotaPercent != null ? Number(sample.quotaPercent) : null,
        resetAt: (sample && sample.quotaResets) || null,
        blockedByWeekly: false,
        note: null,
      },
      {
        key: 'codex-weekly',
        label: 'Codex · Weekly',
        pct: sample && sample.weeklyPercent != null ? Number(sample.weeklyPercent) : null,
        resetAt: (sample && sample.weeklyResets) || null,
        blockedByWeekly: false,
        note: null,
      },
    ];
  }

  const gem = models.find((m) => (m.provider || providerOf(m.id)) === 'gemini' && (m.quotaPercent != null || m.weeklyPercent != null));
  const cl = models.find((m) => (m.provider || providerOf(m.id)) === 'claude' && (m.quotaPercent != null || m.weeklyPercent != null));
  if (!gem && !cl) return null;

  const cwPct = cl && cl.weeklyPercent != null ? Number(cl.weeklyPercent) : null;
  const c5Raw = cl && cl.quotaPercent != null ? Number(cl.quotaPercent) : null;
  const c5Iso = (cl && cl.quotaResets) || null;
  const claudeBlocked = Boolean(cwPct !== null && cwPct <= 0 && (!c5Iso || c5Raw === null));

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
      pct: claudeBlocked ? null : c5Raw,
      resetAt: c5Iso,
      blockedByWeekly: claudeBlocked,
      note: claudeBlocked ? 'Đã đạt giới hạn tuần' : null,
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

function cockpitNickView(n) {
  const rawEmail = typeof n.email === 'string' ? n.email.trim() : '';
  const rawLabel = typeof n.label === 'string' ? n.label.trim() : '';
  const inferredEmail =
    rawEmail || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawLabel) ? rawLabel : '');
  const primaryTitle = inferredEmail || rawLabel || n.id;
  let secondaryLabel = '';
  if (inferredEmail && rawLabel && rawLabel.toLowerCase() !== inferredEmail.toLowerCase()) {
    secondaryLabel = rawLabel;
  } else if (n.accountName && String(n.accountName).trim().toLowerCase() !== primaryTitle.toLowerCase()) {
    secondaryLabel = String(n.accountName).trim();
  }

  const avail = nickAvailableModels(n);
  let readyState = n.readyState || '';
  if (!['ready', 'needs_verification', 'exhausted', 'offline'].includes(readyState)) {
    if (n.loggedIn && n.canPin) {
      readyState = (n.models || []).length > 0 && avail.length === 0 ? 'exhausted' : 'ready';
    } else {
      readyState = 'offline';
    }
  }
  const isReady = typeof n.isReady === 'boolean' ? n.isReady : Boolean(readyState === 'ready' && n.loggedIn && n.canPin);
  const cockpitReady = Boolean(n.cockpitReady);
  const needsIsolatedInit = Boolean(cockpitReady && !n.loggedIn && readyState === 'ready');
  const isCurrent =
    typeof n.isCurrent === 'boolean'
      ? n.isCurrent
      : Boolean((n.id === 'ag-default' && n.loggedIn) || (n.pinReason && /active/i.test(n.pinReason)));

  let planTier = n.planTier ? String(n.planTier).trim().toUpperCase() : '';
  if (!planTier) {
    if (n.authMode === 'byom-api') planTier = 'API';
    else if (nickPlatformKey(n) === 'codex' && n.loggedIn) planTier = 'PLUS';
    else if (nickPlatformKey(n) === 'antigravity' && n.loggedIn && (n.models || []).some((m) => m.weeklyPercent != null || m.weeklyRemaining)) {
      planTier = 'PRO';
    }
  }

  const quotaGrid =
    readyState === 'needs_verification'
      ? null
      : Array.isArray(n.quotaGrid) && n.quotaGrid.length > 0
      ? n.quotaGrid
      : synthesizeQuotaGridFromModels(n);

  let totalQuotaScore = Number(n.totalQuotaScore);
  if (!Number.isFinite(totalQuotaScore)) {
    if (Array.isArray(quotaGrid) && quotaGrid.length) {
      totalQuotaScore = quotaGrid.reduce((sum, c) => sum + (c && c.pct != null && Number.isFinite(Number(c.pct)) ? Number(c.pct) : 0), 0);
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
    platformKey: nickPlatformKey(n),
    platformLabel: nickProviderLabel(n.provider, n.authMode),
    readyState,
    isReady,
    cockpitReady,
    needsIsolatedInit,
    isCurrent,
    planTier,
    verifyUrl: n.verifyUrl || DEFAULT_VERIFY_URL,
    quotaGrid,
    availModels: avail,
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
  else if (upper.includes('API') || upper.includes('KEY')) cls = 'plan-api';
  return h('span', { class: `ck-plan ${cls}` }, upper);
}

/* ---------- Resizable Drawer & Tile Scale ---------- */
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
  const clamped = Math.round(Math.min(360, Math.max(210, Number(px) || 240)));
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
    if (Number.isFinite(savedScale) && savedScale >= 210 && savedScale <= 360) {
      S.tileScale = savedScale;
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

/* ---------- language vibe switcher ---------- */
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
  setTxt('#tab-board', 'Việc', 'Việc');
  setTxt('#tab-office', 'Văn phòng', 'Văn phòng');
  setTxt('#tab-accounts', 'Tài khoản', 'Tài khoản');
  setBtnContent('#btn-theme', 'palette', tx('Đổi màu', 'Giao diện'));
  setTxt('#lbl-theme-bg', 'Tông nền', 'Chế độ nền');
  setTxt('#lbl-theme-accent', 'Màu nhấn', 'Màu chủ đạo');
  setBtnContent('#btn-new', 'plus', tx('Lên kèo mới', 'Việc mới'));

  setTxt(
    '#board-hint',
    'Các ô việc chia đều kích thước. Bấm vào từng ô để mở rộng, gắn nick sẵn sàng hoặc copy prompt.',
    'Các ô công việc có kích thước bằng nhau. Bấm vào từng ô để xem chi tiết và thao tác.'
  );
  setTxt('[data-col-title="todo"]', 'Hàng đợi', 'Chờ giao');
  setTxt('[data-col-title="running"]', 'Đang cày', 'Đang chạy');
  setTxt('[data-col-title="done"]', 'Đã chốt', 'Hoàn thành');

  setBtnContent('#office-floor-btn', 'folder', tx('Đổi floor', 'Đổi thư mục'));
  setBtnContent('#office-reload', 'refresh', tx('Tải lại', 'Tải lại'));
  setBtnContent('#office-pw', 'copy', tx('Copy pass', 'Copy mật khẩu'));
  setBtnContent('#office-ext', 'external', tx('Mở trình duyệt', 'Mở ngoài'));
  setTxt('#office-empty-title', 'Văn phòng 3D đang nghỉ', 'Agent Office đang tắt');
  setTxt(
    '#office-empty-desc',
    'Bấm "Bật văn phòng" để lên đèn. Đã khóa lỗi chuột tự quay vòng và trượt camera trên khung 3D.',
    'Bấm "Bật văn phòng" để khởi chạy. Đã tích hợp bộ ổn định chuột chống quay và chống trượt.'
  );

  setTxt('#acct-main-title', 'Quản lý tài khoản · Tổng quan tài khoản', 'Quản lý tài khoản · Tổng quan tài khoản');
  setTxt(
    '#acct-main-sub',
    'Theo dõi trực tiếp Gmail, gói ULTRA/PRO/PLUS và lưới hạn mức 5h · tuần chuẩn Cockpit Tools. Bấm thẳng nick Sẵn sàng để chia Agent chạy song song.',
    'Theo dõi Gmail, gói dịch vụ và hạn mức 5h · tuần theo chuẩn Cockpit Tools. Bấm vào tài khoản Sẵn sàng để giao việc ngay.'
  );
  setBtnContent('#ck-btn-add-nick', 'plus', tx('Thêm nick', 'Thêm nick'));
  setBtnContent('#btn-refresh-models', 'refresh', tx('Làm mới', 'Làm mới'));
  setBtnContent('#ck-btn-open-cockpit', 'external', 'Cockpit Tools');
  setTxt('#opt-sort-quota', 'Theo tổng hạn mức', 'Theo tổng hạn mức');
  setTxt('#opt-sort-ready', 'Ưu tiên nick Sẵn sàng', 'Ưu tiên nick Sẵn sàng');
  setTxt('#opt-sort-recent', 'Mới chuyển gần đây', 'Mới chuyển gần đây');

  setTxt(
    '#dual-title',
    'Khu 2 · Chạy Song Song 2 Acc (AG #1 + AG #2 / Codex #1 + Codex #2) & Thêm Nick Mới',
    'Khu 2 · Đăng Nhập Song Song 2 Tài Khoản & Thêm Hồ Sơ Mới'
  );
  setTxt(
    '#dual-sub',
    'Dựng sẵn 2 slot độc lập cho Antigravity và Codex, kèm khung thêm nhanh cửa sổ phụ, API Key hoặc Pool GPT.',
    'Cấu hình 2 tài khoản song song độc lập hoặc tạo thêm hồ sơ mới.'
  );
  setTxt('#surface-title', 'Khu 3 · Kết Nối Bề Mặt Chung (IDE · App · CLI & GitHub)', 'Khu 3 · Kết Nối Bề Mặt Chung (IDE · App · CLI & GitHub)');

  setTxt('#lbl-sec-goal', 'Mục tiêu chốt hạ', 'Mục tiêu công việc');
  setTxt('#lbl-sec-conv', 'Folder Conversations của Antigravity & Chọn Phiên Chat', 'Thư mục Conversations AG & Chọn Chat');
  setTxt('#lbl-proj-path', 'Đường dẫn (mặc định trỏ thẳng folder conversations hiện tại của Antigravity)', 'Đường dẫn thư mục conversations của Antigravity');
  setTxt('#d-mode-new', 'Tạo chat mới trong AG', 'Tạo cuộc trò chuyện mới');
  setTxt('#d-mode-existing', 'Chọn chat hiện có trong AG', 'Chọn cuộc trò chuyện sẵn có');
  setBtnContent('#d-refresh-convs', 'refresh', tx('Làm mới list chat', 'Làm mới danh sách'));
  setBtnContent('#d-open-ag', 'external', tx('Mở Antigravity', 'Mở Antigravity'));
  setBtnContent('#d-reset-ag-dir', 'folder', 'Folder AG');
  setBtnContent('#d-pick', 'folder', tx('Chọn folder', 'Chọn thư mục'));
  setBtnContent('#d-pick-conv-file', 'chat', tx('Chọn file chat', 'Chọn file chat'));
  setBtnContent('#d-add-agent', 'plus', tx('Thêm Agent', 'Thêm Agent'));
  setBtnContent('#d-close', 'close', tx('Đóng', 'Đóng'));
  setBtnContent('#d-copy', 'copy', 'Copy prompt');
  setBtnContent('#d-delete', 'trash', tx('Xoá kèo', 'Xoá'));
  setBtnContent('#nf-pool-btn', 'plus', tx('Thêm nick GPT vô pool agy-byom', 'Thêm tài khoản GPT vào pool agy-byom'));
  setTxt('#lbl-sec-agents', 'Đội hình Agent theo Nick (Ô vuông tự giãn nở)', 'Phân công Agent theo Nick');
  setTxt('#lbl-tile-scale', 'Cỡ ô vuông', 'Cỡ ô vuông');
  setTxt('#lbl-codex-check', 'Ghép nhánh xong nhờ Codex soi lại code', 'Codex review sau khi ghép nhánh');
  setTxt('#lbl-sec-chat', 'Diễn biến trong phiên Chat / Swarm đã gắn', 'Nội dung hội thoại / Swarm');
  setTxt('#d-save', 'Lưu nháp', 'Lưu');

  const searchEl = $('#ck-search');
  if (searchEl) {
    searchEl.placeholder = tx(
      'Tìm kiếm tài khoản (Gmail, tên nick, ULTRA/PRO/FREE)...',
      'Tìm kiếm tài khoản (Gmail, tên hồ sơ, ULTRA/PRO/FREE)...'
    );
  }

  updateConnLabel();
  syncOverlayBtn();
  setNickFormMode(S.nickMode);
  renderBoard();
  if (S.view === 'accounts') renderAccounts();
  if (S.view === 'office' && S.office) syncOfficeMouseBtn();
  if (S.current) fillDrawer();
}

function updateConnLabel() {
  const el = $('#conn');
  if (!el) return;
  el.textContent = S.ag.connected
    ? tx('AG đã nối dây', 'Antigravity đã kết nối')
    : tx('AG chế độ copy', 'Antigravity: chế độ copy');
  el.classList.toggle('ok', Boolean(S.ag.connected));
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
  if (typeof api.overlayToggle !== 'function') return;
  const btn = $('#btn-overlay');
  if (btn) btn.disabled = true;
  try {
    const st = await api.overlayToggle();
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

/* ---------- presets & nick catalog ---------- */
async function ensurePresets() {
  if (Array.isArray(S.presets) && S.presets.length) return S.presets;
  if (!S.presetsPromise) {
    S.presetsPromise = (typeof api.presets === 'function' ? api.presets() : Promise.resolve(DEFAULT_PRESETS))
      .then((list) => {
        S.presets = [...new Set(['gemini', 'anthropic', ...(Array.isArray(list) ? list : DEFAULT_PRESETS)])];
        syncNickPresetSelect();
        return S.presets;
      })
      .catch(() => {
        S.presets = [...DEFAULT_PRESETS];
        syncNickPresetSelect();
        return S.presets;
      })
      .finally(() => {
        S.presetsPromise = null;
      });
  }
  return S.presetsPromise;
}

function applyNickCatalog(cat) {
  const rawNicks = Array.isArray(cat && cat.nicks) ? cat.nicks : [];
  const availMap = new Map(
    (Array.isArray(cat && cat.availableNickModels) ? cat.availableNickModels : []).map((n) => [n.id, n])
  );
  S.nicks = rawNicks.map((n) => {
    const models = Array.isArray(n.models) ? n.models : [];
    let availableModels = Array.isArray(n.availableModels) ? n.availableModels : null;
    if (!availableModels && availMap.has(n.id) && Array.isArray(availMap.get(n.id).models)) {
      availableModels = availMap.get(n.id).models;
    }
    if (!availableModels) {
      availableModels =
        n.loggedIn && n.canPin
          ? models.filter((m) => (m.quotaPercent == null || m.quotaPercent > 0) && (m.weeklyPercent == null || m.weeklyPercent > 0))
          : [];
    }
    return { ...n, models, availableModels };
  });
  S.availableNickModels = S.nicks.filter((n) => isNickReady(n));
}

async function loadNickCatalog() {
  if (typeof api.nickCatalog === 'function') {
    try {
      const cat = await api.nickCatalog();
      if (cat && Array.isArray(cat.nicks)) {
        applyNickCatalog(cat);
        return;
      }
    } catch {
      // ignore
    }
  }
}

async function loadAgConversations(customDir) {
  if (typeof api.agConversations !== 'function') return;
  try {
    const res = await api.agConversations(customDir || undefined);
    if (res && typeof res === 'object') {
      if (res.defaultConversationsDir && !S.ag.conversationsDir) {
        S.ag.conversationsDir = res.defaultConversationsDir;
      }
      S.agConvs = Array.isArray(res.items) ? res.items : [];
      if (S.current) renderConvSelector();
    }
  } catch {
    // ignore
  }
}

/* ---------- views ---------- */
function view(name) {
  S.view = name;
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (name !== 'board') closeDrawer();
  if (name === 'accounts') renderAccounts();
  if (name === 'office') enterOffice();
  else api.officeHide();
}

/* ---------- office (Agent Office 3D + mouse stabilizer) ---------- */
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

async function enterOffice() {
  const st = await api.officeStatus();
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
  if (st.running && S.view === 'office' && $('#drawer-backdrop').hidden && $('#theme-pop').hidden) placeOffice();
  else api.officeHide();
}

function placeOffice() {
  const r = $('#office-host').getBoundingClientRect();
  if (r.width > 0 && r.height > 0) api.officeShow({ x: r.left, y: r.top, width: r.width, height: r.height });
}

async function toggleOffice() {
  const btn = $('#office-toggle');
  btn.disabled = true;
  try {
    if (S.office && S.office.running) {
      const r = await api.officeStop();
      if (!r.ok) toast(r.error);
    } else {
      setBtnContent(btn, 'refresh', tx('Đang lên đèn...', 'Đang khởi động...'));
      await api.officeStart();
      toast(tx('Văn phòng 3D đã lên sóng!', 'Đã bật văn phòng 3D'));
    }
  } catch (e) {
    toast(e.message);
  }
  await enterOffice();
}

async function toggleOfficeMouseMode() {
  if (typeof api.officeSetMouseMode !== 'function') return;
  const cur = (S.office && S.office.mouseMode) === 'fps' ? 'fps' : 'drag';
  const next = cur === 'fps' ? 'drag' : 'fps';
  try {
    const r = await api.officeSetMouseMode(next);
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

/* ---------- board (uniform equal-sized collapsed tiles) ---------- */
function statusLabel(st) {
  if (st === 'running') return tx('Đang cày', 'Đang chạy');
  if (st === 'done') return tx('Đã chốt', 'Hoàn thành');
  return tx('Hàng đợi', 'Chờ giao');
}

function renderBoard() {
  const statsEl = $('#board-stats');
  if (statsEl) {
    statsEl.textContent = `${S.tasks.length} ${tx('việc tổng cộng', 'việc')} · ${pinnableNicks().length} ${tx('nick sẵn sàng', 'nick sẵn sàng')}`;
  }
  document.querySelectorAll('.col').forEach((col) => {
    const st = col.dataset.status;
    const items = S.tasks.filter((t) => t.status === st);
    col.querySelector('.count').textContent = items.length;
    const body = col.querySelector('.col-body');
    const emptyMsg =
      st === 'todo'
        ? tx('Chưa có việc chờ. Bấm "+ Lên kèo mới" góc trên để bắt đầu.', 'Chưa có việc chờ giao.')
        : st === 'running'
        ? tx('Chưa có đội nào đang chạy.', 'Chưa có việc đang chạy.')
        : tx('Chưa chốt xong việc nào.', 'Chưa có việc hoàn thành.');
    body.replaceChildren(...(items.length ? items.map(taskCard) : [h('div', { class: 'empty-col' }, emptyMsg)]));
  });
}

function taskCard(t) {
  const chatBadge = t.conversationId ? tx('Chat có sẵn', 'Đã gắn chat') : tx('Chat mới', 'Tạo chat mới');
  const agentsList = Array.isArray(t.agents) ? t.agents : [];
  const provDots = agentsList.slice(0, 6).map((agItem) => {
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
  const activateCard = () => {
    if (S.current && S.current.id === t.id && !$('#drawer-backdrop').hidden) return;
    if (!confirmDiscardIfDirty()) return;
    openDrawer(t.id);
  };
  const titleText = t.title || tx('Việc chưa đặt tên', '(chưa đặt tên)');
  return h(
    'div',
    {
      class: `card ${S.current && S.current.id === t.id ? 'selected' : ''}`.trim(),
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
      h('span', { class: 'row' }, h('span', { class: 'card-status-dot', 'aria-hidden': 'true' }), h('span', { class: 'card-tag' }, statusLabel(t.status))),
      h('span', { class: 'card-time' }, fmtTime(t.updatedAt))
    ),
    h('div', { class: 'card-title' }, titleText),
    h(
      'div',
      { class: 'card-foot' },
      h('span', { class: 'row' }, provWrap, h('span', {}, `${agentsList.length} agent · ${chatBadge}`)),
      h('span', { class: 'card-open-hint' }, tx('Mở rộng', 'Mở rộng'))
    )
  );
}

/* ---------- zoomed resizable task modal (#drawer) ---------- */
function setDirty(flag) {
  const next = Boolean(flag);
  if (next) S.editRev += 1;
  S.dirty = next;
  const pill = $('#d-dirty');
  if (pill) pill.hidden = !S.dirty;
}

function confirmDiscardIfDirty() {
  if (!S.current || !S.dirty) return true;
  return window.confirm(tx('Việc này đang sửa dở chưa lưu. Đóng luôn và bỏ phần vừa sửa?', 'Việc này có thay đổi chưa lưu. Đóng và bỏ thay đổi?'));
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
    if (!a.nickId && a.model) {
      a.nickId = bestNickForModel(a.model) || '';
    } else if (!a.nickId && !a.model) {
      a.nickId = defaultFirstNickId();
    }
    if (a.nickId && !a.model && !task.id) {
      a.model = defaultModelForNick(a.nickId);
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
  const pinnable = pinnableNicks();
  if (S.nicks.length) {
    let pairs = 0;
    pinnable.forEach((n) => {
      pairs += nickAvailableModels(n).length;
    });
    return tx(
      `${pinnable.length} nick sẵn sàng · ${pairs} model còn hạn mức`,
      `${pinnable.length} nick sẵn sàng · ${pairs} model còn lượt`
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
  if (S.view === 'office') api.officeHide();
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
  api.officeHide();
  view('board');
  openDrawer(null, { initialNickId: nick.id });
  const v = cockpitNickView(nick);
  toast(tx(`Đã mở Việc mới với nick ${v.primaryTitle}`, `Đã chọn sẵn tài khoản ${v.primaryTitle}`));
}

function closeDrawer() {
  const drawerEl = $('#drawer');
  const wasOpen = Boolean(drawerEl && !drawerEl.hidden);
  S.drawerToken += 1;
  if (drawerEl) drawerEl.hidden = true;
  $('#drawer-backdrop').hidden = true;
  S.current = null;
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
        ? tx('— Chọn một phiên chat hiện có trong AG —', '— Chọn cuộc trò chuyện hiện có —')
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
      hint.textContent = tx(
        `Đang trỏ vào phiên chat AG (${t.conversationId.slice(0, 8)}). Copy prompt xong dán vào cuộc chat đó trong Antigravity để chạy tiếp.`,
        `Đã chọn cuộc trò chuyện (${t.conversationId.slice(0, 8)}). Dán prompt vào cuộc trò chuyện đó trong Antigravity.`
      );
    } else if (isExisting) {
      hint.textContent = tx(
        'Chọn một cuộc trò chuyện sẵn có từ thư mục conversations của Antigravity ở danh sách trên.',
        'Chọn một cuộc trò chuyện hiện có từ danh sách trên.'
      );
    } else {
      hint.textContent = S.ag.connected
        ? tx(
            'Chế độ Tạo chat mới: bấm Chốt giao việc sẽ tự mở cuộc chat mới trong Antigravity.',
            'Chế độ tạo chat mới: bấm Giao việc để tự mở cuộc trò chuyện mới trong Antigravity.'
          )
        : tx(
            'Chế độ Tạo chat mới: bấm Copy prompt hoặc Chốt giao việc rồi dán vào chat mới trong Antigravity.',
            'Chế độ tạo chat mới: copy prompt và dán vào cuộc trò chuyện mới trong Antigravity.'
          );
    }
  }
}

function agProfileNicksInTask(task) {
  if (!task || !Array.isArray(task.agents)) return [];
  const seen = new Set();
  const list = [];
  for (const a of task.agents) {
    if (!a || !a.nickId || seen.has(a.nickId)) continue;
    const n = findNick(a.nickId);
    if (n && n.authMode === 'ag-profile') {
      seen.add(n.id);
      list.push(n);
    }
  }
  return list;
}

function hasAgSlot2Agent(task) {
  return agProfileNicksInTask(task).length > 0;
}

function syncAg2CopyButton() {
  const ag2Btn = $('#d-copy-ag2');
  if (!ag2Btn || !S.current) return;
  const agProfiles = agProfileNicksInTask(S.current);
  ag2Btn.hidden = agProfiles.length === 0;
  if (!agProfiles.length) return;
  if (agProfiles.length === 1) {
    const v = cockpitNickView(agProfiles[0]);
    setBtnContent(ag2Btn, 'copy', tx('Copy riêng AG #2', 'Copy riêng AG #2'));
    ag2Btn.title = tx(
      `Copy phần prompt dành riêng cho cửa sổ Antigravity độc lập (${v.primaryTitle})`,
      `Copy prompt riêng cho cửa sổ độc lập (${v.primaryTitle})`
    );
  } else {
    const names = agProfiles.map((n) => cockpitNickView(n).primaryTitle).join(', ');
    setBtnContent(ag2Btn, 'copy', tx(`Copy riêng ${agProfiles.length} cửa sổ AG phụ`, `Copy riêng (${agProfiles.length} cửa sổ AG)`));
    ag2Btn.title = tx(
      `Copy các khối prompt tách riêng cho ${agProfiles.length} cửa sổ Antigravity độc lập: ${names}`,
      `Copy prompt tách riêng cho từng cửa sổ độc lập: ${names}`
    );
  }
}

function fillDrawer() {
  const t = S.current;
  if (!t) return;
  $('#d-status-pill').textContent = statusLabel(t.status);
  $('#d-title').value = t.title;
  $('#d-project').value = t.project || S.ag.conversationsDir || '';
  $('#d-goal').value = t.goal;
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

  const dispatchBtn = $('#d-dispatch');
  const isNewChat = t.chatMode !== 'existing' && !t.conversationId;
  setBtnContent(
    dispatchBtn,
    'bolt',
    S.ag.connected && isNewChat ? tx('Chốt giao việc (Mở chat AG)', 'Giao việc') : tx('Chốt giao việc (Copy)', 'Giao việc (copy)')
  );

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

/* ---------- Nick-based Agent Picker & Square Grid (#d-ready-nicks & #d-agents) ---------- */
function pickReadyNickForAgent(nickId) {
  if (!S.current) return;
  const nick = findNick(nickId);
  if (!nick) return;
  const bestModel = defaultModelForNick(nickId);
  const emptyAgent = S.current.agents.find((a) => !a.nickId || !findNick(a.nickId) || !isNickReady(findNick(a.nickId)) || !a.model);
  if (emptyAgent) {
    emptyAgent.nickId = nickId;
    emptyAgent.model = bestModel;
  } else {
    S.current.agents.push({
      name: '',
      nickId,
      model: bestModel,
      mission: '',
    });
  }
  setDirty(true);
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

function renderReadyNicksQuickBar() {
  const bar = $('#d-ready-nicks');
  if (!bar) return;
  if (!S.current) {
    bar.replaceChildren();
    return;
  }
  const readyViews = S.nicks.map(cockpitNickView).filter((v) => v.isReady);
  if (!readyViews.length) {
    bar.replaceChildren(
      h('span', { class: 'ready-nicks-title' }, tx('Chọn nhanh theo Nick sẵn sàng:', 'Chọn nhanh theo Nick sẵn sàng:')),
      h(
        'span',
        { class: 'muted small' },
        tx('Chưa có nick nào Sẵn sàng — mở tab Tài khoản để đăng nhập hoặc xác minh.', 'Chưa có tài khoản sẵn sàng.')
      )
    );
    return;
  }

  const countByNick = new Map();
  (S.current.agents || []).forEach((a) => {
    if (a.nickId) countByNick.set(a.nickId, (countByNick.get(a.nickId) || 0) + 1);
  });

  bar.replaceChildren(
    h('span', { class: 'ready-nicks-title' }, tx('Chọn nhanh theo Nick sẵn sàng:', 'Chọn nhanh theo Nick sẵn sàng:')),
    ...readyViews.map((v) => {
      const assignedCount = countByNick.get(v.nick.id) || 0;
      return h(
        'button',
        {
          type: 'button',
          class: `ready-nick-pill ${assignedCount > 0 ? 'is-picked' : ''}`,
          title: tx(
            `Bấm để thêm/gán Agent chạy bằng ${v.primaryTitle} (${v.availModels.length} model sẵn sàng)`,
            `Thêm hoặc gán Agent chạy trên ${v.primaryTitle}`
          ),
          onclick: () => pickReadyNickForAgent(v.nick.id),
        },
        h('span', { class: 'dot-ready' }),
        h('span', { class: 'rn-email' }, v.primaryTitle),
        v.planTier ? planBadgeEl(v.planTier) : null,
        assignedCount > 0 ? h('span', { class: 'rn-count' }, `x${assignedCount}`) : iconSvg('plus')
      );
    })
  );
}

function nickSelect(agent, onPick) {
  const views = S.nicks.map(cockpitNickView);
  const readyList = views.filter((v) => v.isReady);
  const notReadyList = views.filter((v) => !v.isReady);
    const sel = h('select', {
    class: 'nick-select',
    title: 'Chọn Nick thực thi (Gmail / Hồ sơ) cho Agent này',
    'aria-label': 'Chọn Nick thực thi (Gmail / Hồ sơ)',
    onchange: (e) => onPick(e.target.value),
  });

  if (!readyList.length && !notReadyList.length) {
    sel.append(h('option', { value: '' }, tx('— Chưa có nick nào đăng nhập —', '— Chưa có nick khả dụng —')));
  } else {
    sel.append(h('option', { value: '' }, tx('— Chọn Nick thực thi (Gmail / Hồ sơ) —', '— Chọn Nick thực thi —')));
    if (readyList.length) {
      const ogReady = h('optgroup', { label: tx('Nick Sẵn sàng', 'Tài khoản Sẵn sàng') });
      readyList.forEach((v) => {
        const cnt = v.availModels.length;
        const tierPart = v.planTier ? ` · ${v.planTier}` : ` · ${v.platformLabel}`;
        ogReady.append(
          h('option', { value: v.nick.id }, `[Sẵn sàng] ${v.primaryTitle}${tierPart} (${cnt} model)`)
        );
      });
      sel.append(ogReady);
    }
    if (notReadyList.length) {
      const ogOther = h('optgroup', { label: tx('Chưa sẵn sàng / Cần xác minh', 'Chưa sẵn sàng') });
      notReadyList.forEach((v) => {
        const tag =
          v.readyState === 'needs_verification'
            ? 'Cần xác minh web'
            : v.needsIsolatedInit
            ? 'Mở cửa sổ riêng 1 lần'
            : v.readyState === 'exhausted'
            ? 'Hết hạn mức'
            : 'Chưa đăng nhập';
        ogOther.append(h('option', { value: v.nick.id }, `[${tag}] ${v.primaryTitle}`));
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
    title: 'Chọn Agent / Model thuộc Nick đã chọn',
    'aria-label': 'Chọn Agent / Model',
    onchange: (e) => onPick(e.target.value),
  });
  const sourceAvail = S.nicks.length ? (nick ? nickAvailableModels(nick) : []) : S.available;
  const emptyText =
    S.nicks.length && !nick
      ? tx('— Chọn Nick ở trên trước —', '— Chọn Nick trước —')
      : sourceAvail.length
      ? tx('— Chọn Model còn hạn mức —', '— Chọn Model còn lượt —')
      : tx('— Nick này chưa có model khả dụng —', '— Chưa có model còn lượt —');
  sel.append(h('option', { value: '' }, emptyText));

  for (const p of ['gpt', 'gemini', 'claude', 'other']) {
    const list = sourceAvail.filter((m) => (m.provider || providerOf(m.id)) === p);
    if (!list.length) continue;
    const og = h('optgroup', { label: PROVIDER[p] });
    list.forEach((m) =>
      og.append(
        h(
          'option',
          { value: m.id },
          `${m.displayName || m.id}${m.quotaRemaining ? ` · ${m.quotaRemaining}` : ''}${
            m.weeklyRemaining ? ` (tuần ${m.weeklyRemaining})` : ''
          }`
        )
      )
    );
    sel.append(og);
  }

  if (agent.model && !sourceAvail.some((m) => m.id === agent.model)) {
    const warnDetail = S.nicks.length && !nick ? 'chưa gắn nick' : 'hết lượt / chưa sẵn sàng';
    sel.append(h('option', { value: agent.model }, `[Kiểm tra lại] ${displayName(agent.model, nick)} · ${warnDetail}`));
  }
  sel.value = agent.model || '';
  return sel;
}

function renderAgents() {
  renderReadyNicksQuickBar();
  const wrap = $('#d-agents');
  if (!wrap) return;
  if (!S.current) {
    wrap.replaceChildren();
    return;
  }
  applyTileScale(S.tileScale, { save: false });

  const agProfilesInTask = agProfileNicksInTask(S.current);
  const multiAgProfiles = agProfilesInTask.length >= 2;
  const poolAccountIds = new Set();
  const tiles = S.current.agents.map((a, i) => {
    const nick = findNick(a.nickId);
    const nv = nick ? cockpitNickView(nick) : null;
    const p = a.model ? providerOf(a.model) : nickColorKey(nick);
    const m = findNickModel(nick, a.model) || (!nick ? modelInfo(a.model) : null);
    const autoProvider = a.model ? providerOf(a.model) : nick ? nickColorKey(nick) : 'agent';
    const autoName = `${autoProvider}-${i + 1}`;

    let poolConflict = false;
    if (nick && nick.authMode === 'byom-chatgpt') {
      const key = nick.byomAccountId || nick.id;
      if (poolAccountIds.size > 0 && !poolAccountIds.has(key)) poolConflict = true;
      poolAccountIds.add(key);
    }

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
            h('span', {}, m.quotaRemaining || (m.weeklyRemaining ? `W:${m.weeklyRemaining}` : 'OK'))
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
      // 1) Top header: provider dot + @agent-name + plan/status badge + remove button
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
      // 2) Nick selector + Gmail & Ready status subline
      h(
        'div',
        { class: 'agent-field-block' },
        h(
          'div',
          { class: 'agent-field-head' },
          h('span', { class: 'agent-field-label' }, tx('Nick thực thi (Gmail / Hồ sơ)', 'Nick thực thi (Gmail / Hồ sơ)')),
          nv
            ? h(
                'span',
                { class: `pin-tag ${nv.isReady ? 'ok' : 'warn'}` },
                nv.isReady
                  ? 'Sẵn sàng'
                  : nv.readyState === 'needs_verification'
                  ? 'Cần xác minh'
                  : 'Chưa sẵn sàng'
              )
            : null
        ),
        nickSelect(a, (v) => {
          a.nickId = v;
          const nextNick = findNick(v);
          const nextAvail = nickAvailableModels(nextNick);
          if (a.model && !nextAvail.some((x) => x.id === a.model)) {
            a.model = defaultModelForNick(v);
            if (!a.name || /^(gpt|gemini|claude|codex|other|agent)-\d+$/.test(a.name)) a.name = '';
          } else if (!a.model && nextAvail.length) {
            a.model = defaultModelForNick(v);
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
              multiAgProfiles && nick && nick.authMode === 'ag-profile'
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
                  ? tx(`Hồ sơ cũ không khớp: ${a.nickId}`, `Hồ sơ không tồn tại: ${a.nickId}`)
                  : tx('Chưa chọn nick thực thi', 'Chưa chọn nick')
              )
            )
      ),
      // 3) Model selector + mini mana bar
      h(
        'div',
        { class: 'agent-field-block' },
        h(
          'div',
          { class: 'agent-field-head' },
          h('span', { class: 'agent-field-label' }, tx('Agent / Model (theo Nick)', 'Agent / Model (theo Nick)')),
          miniMana
        ),
        modelSelect(a, nick, (v) => {
          a.model = v;
          if (!a.name || /^(gpt|gemini|claude|codex|other|agent)-\d+$/.test(a.name)) a.name = '';
          setDirty(true);
          renderAgents();
        })
      ),
      poolConflict
        ? h(
            'div',
            { class: 'small warn-text' },
            tx(
              'Pool GPT chỉ active 1 nick/lượt — dùng Codex #1 + #2 nếu cần song song.',
              'Pool agy-byom chỉ active 1 tài khoản mỗi lượt.'
            )
          )
        : null,
      // 4) Auto-expanding mission textarea inside the square tile
      h('textarea', {
        class: 'agent-mission',
        'aria-label': 'Nhiệm vụ riêng của Agent',
        placeholder: tx(
          'Nhiệm vụ riêng của Agent này (VD: Thiết kế giao diện bảng tài khoản)...',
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

  const readyCount = pinnableNicks().length;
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
        ? tx(`Đang có ${readyCount} nick sẵn sàng chia việc chạy song song`, `${readyCount} nick sẵn sàng để phân công`)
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
    await api.copy(str);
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
  const saved = await api.saveTask(snap);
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
  const v = await api.validateTask(snap);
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
    const promptText = await api.taskPrompt(saved);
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

async function copySecondaryAgPrompt(targetNickId = null) {
  if (!S.current || typeof api.secondaryAgPrompt !== 'function') return;
  const snap = snapshotTaskFromDrawer({ autoFillDefaults: true });
  if (!snap) return;
  const specificId = typeof targetNickId === 'string' && targetNickId ? targetNickId : null;
  const agProfiles = agProfileNicksInTask(S.current);
  try {
    const payload = specificId
      ? { ...snap, agents: snap.agents.filter((a) => a.nickId === specificId) }
      : snap;
    const text = await api.secondaryAgPrompt(payload, specificId);
    if (!text) {
      toast(tx('Chưa có agent nào ghim vào cửa sổ Antigravity phụ.', 'Chưa có agent dùng cửa sổ Antigravity phụ.'));
      return;
    }
    await writeClipboardReliable(text);
    if (specificId) {
      const targetNick = findNick(specificId);
      const label = targetNick ? cockpitNickView(targetNick).primaryTitle : specificId;
      toast(tx(`Đã copy prompt riêng cho cửa sổ độc lập ${label}!`, `Đã copy prompt riêng cho cửa sổ ${label}.`));
    } else if (agProfiles.length >= 2) {
      const names = agProfiles.map((n) => cockpitNickView(n).primaryTitle).join(', ');
      toast(
        tx(
          `Đã copy ${agProfiles.length} khối prompt tách riêng (${names}) — dán từng khối vào đúng cửa sổ AG tương ứng!`,
          `Đã copy prompt tách riêng cho ${agProfiles.length} cửa sổ Antigravity độc lập (${names}).`
        )
      );
    } else {
      const onlyLabel = agProfiles[0] ? cockpitNickView(agProfiles[0]).primaryTitle : 'Antigravity #2';
      toast(tx(`Đã copy phần prompt riêng cho cửa sổ độc lập ${onlyLabel}!`, `Đã copy prompt riêng cho ${onlyLabel}.`));
    }
  } catch (e) {
    toast(e.message || 'Không copy được prompt AG phụ');
  }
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
    const prep =
      typeof api.prepareDispatch === 'function'
        ? await api.prepareDispatch(saved)
        : { prompt: await api.taskPrompt(saved) };
    const text = prep && typeof prep.prompt === 'string' ? prep.prompt : String(prep || '');

    const runningTask = JSON.parse(JSON.stringify(saved));
    const wantsNewChat = runningTask.chatMode !== 'existing' && !runningTask.conversationId;

    if (wantsNewChat && S.ag.connected) {
      try {
        const r = await api.agCreate({ title: `Việc: ${runningTask.title}`, model: 'gemini-4-hydrogen-high', prompt: text });
        runningTask.conversationId = r.id;
        runningTask.chatMode = 'existing';
        toast(tx('Đã mở thẳng cuộc chat mới trong Antigravity!', 'Đã mở chat mới trong Antigravity'));
      } catch (e) {
        await writeClipboardReliable(text);
        toast(tx(`Chưa tự mở được chat (${e.message}), đã copy sẵn prompt vào clipboard.`, `Không mở được chat (${e.message}). Đã copy prompt.`));
      }
    } else {
      await writeClipboardReliable(text);
      toast(
        runningTask.conversationId
          ? tx(`Đã copy prompt & gắn chat (${runningTask.conversationId.slice(0, 8)}) — dán vào chat đó trong Antigravity.`, 'Đã copy prompt cho cuộc trò chuyện đã chọn.')
          : tx('Đã copy prompt! Mở chat mới trong Antigravity rồi dán vào để chạy.', 'Đã copy prompt. Dán vào chat mới trong Antigravity.')
      );
    }

    if (!wasNewTask && !S.tasks.some((x) => x.id === runningTask.id)) return;
    runningTask.status = 'running';
    const updated = await api.saveTask(runningTask);
    await loadTasks();
    await loadAgConversations(runningTask.project);
    if (isStillCurrent()) {
      if (S.editRev === snapRev) {
        applySavedToCurrent(updated);
        setDirty(false);
        fillDrawer();
      } else {
        S.current.status = updated.status;
        S.current.conversationId = updated.conversationId;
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
    await api.deleteTask(targetId);
    closeDrawer();
    await loadTasks();
    toast(tx('Đã xoá việc.', 'Đã xoá việc'));
  } catch (e) {
    toast(e.message || 'Không xoá được việc');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- live conversation / swarm preview in modal ---------- */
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
  const stale = () => S.chatPollToken !== reqToken || !S.current || S.current.id !== reqTaskId || S.current.conversationId !== reqConvId;

  try {
    const msgs = await api.swarmBoard(reqConvId, reqSeq);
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
    } else if (S.lastSeq === 0 && typeof api.swarmTranscript === 'function') {
      const tr = await api.swarmTranscript(reqConvId, 12);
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
    if (S.ag.connected) {
      try {
        const r = await api.agRunState(reqConvId);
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
function renderCockpitReadyBanner(views) {
  const banner = $('#ck-ready-banner');
  if (!banner) return;
  const totalCount = views.length;
  const readyViews = views.filter((v) => v.isReady || v.cockpitReady);
  const verifyViews = views.filter((v) => v.readyState === 'needs_verification');

  banner.replaceChildren(
    h(
      'div',
      { class: 'ck-summary-counts' },
      h('span', { class: 'ck-stat' }, `Tất cả: ${totalCount}`),
      h('span', { class: 'ck-stat ready' }, `Sẵn sàng: ${readyViews.length}`),
      verifyViews.length > 0 ? h('span', { class: 'ck-stat verify' }, `Cần xác minh: ${verifyViews.length}`) : null
    ),
    h('span', { class: 'ck-ready-divider' }),
    h(
      'div',
      { class: 'ck-ready-strip' },
      h(
        'span',
        { class: 'ck-ready-strip-label' },
        readyViews.length
          ? tx('Nick sẵn sàng:', 'Tài khoản sẵn sàng:')
          : tx('Chưa có nick sẵn sàng — bấm nút Mở trên thẻ bên dưới để đăng nhập.', 'Chưa có tài khoản sẵn sàng.')
      ),
      ...readyViews.map((v) =>
        v.isReady
          ? h(
              'button',
              {
                type: 'button',
                class: 'ck-ready-chip',
                title: tx(
                  `Bấm để mở bảng Việc mới với nick ${v.primaryTitle} đã chọn sẵn`,
                  `Giao việc ngay bằng tài khoản ${v.primaryTitle}`
                ),
                onclick: () => openTaskWithNick(v.nick.id),
              },
              h('span', { class: 'dot-ready' }),
              h('span', { class: 'ck-ready-chip-email' }, v.primaryTitle),
              v.planTier ? planBadgeEl(v.planTier) : null
            )
          : h(
              'button',
              {
                type: 'button',
                class: 'ck-ready-chip cockpit-only',
                title: tx(
                  `Sẵn sàng trong Cockpit — bấm để mở cửa sổ riêng lần đầu cho ${v.primaryTitle}`,
                  `Mở cửa sổ độc lập lần đầu cho ${v.primaryTitle}`
                ),
                onclick: (e) => handleLoginNick(v.nick, e.currentTarget),
              },
              h('span', { class: 'dot-ready cockpit-only' }),
              h('span', { class: 'ck-ready-chip-email' }, v.primaryTitle),
              h('span', { class: 'ck-chip-note' }, '(Mở riêng)'),
              v.planTier ? planBadgeEl(v.planTier) : null
            )
      )
    )
  );
}

function renderQuotaCell(cell) {
  const blocked = Boolean(cell.blockedByWeekly);
  const hasPct = !blocked && cell.pct !== null && cell.pct !== undefined && Number.isFinite(Number(cell.pct));
  const pctNum = hasPct ? Math.max(0, Math.min(100, Math.round(Number(cell.pct)))) : null;

  let stateCls = 'unknown';
  if (hasPct) {
    if (pctNum >= 50) stateCls = 'ok';
    else if (pctNum >= 15) stateCls = 'warn';
    else stateCls = 'bad';
  }

  const barFill = h('i');
  barFill.style.width = hasPct ? `${pctNum}%` : '100%';
  const qbar = h('div', { class: `ck-qbar ${stateCls}` }, barFill);

  const subText = fmtCockpitCountdown(cell.resetAt, cell.note, blocked);
  return h(
    'div',
    { class: 'ck-qbox' },
    h(
      'div',
      { class: 'ck-qtop' },
      h('span', { class: 'ck-qlabel', title: cell.label || '' }, cell.label || ''),
      h('span', { class: `ck-qpct ${stateCls}` }, hasPct ? `${pctNum}%` : '—')
    ),
    qbar,
    h('div', { class: `ck-qsub ${blocked ? 'blocked' : ''}`, title: subText }, subText)
  );
}

async function handleVerifyNickWeb(nick, btn) {
  if (btn) btn.disabled = true;
  try {
    if (typeof api.verifyNickWeb === 'function') {
      const r = await api.verifyNickWeb(nick.id);
      toast((r && r.hint) || tx('Đã mở xác minh web trên trình duyệt.', 'Đã mở trang xác minh tài khoản.'));
      await refreshStatus();
      setTimeout(refreshStatus, 4500);
    } else {
      await handleLoginNick(nick, btn);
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
    if (typeof api.refreshNickQuota === 'function') {
      const cat = await api.refreshNickQuota(nick.id);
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
  const offlineClass = !n.loggedIn && !v.needsIsolatedInit && v.readyState !== 'needs_verification' ? 'is-offline' : '';
  const currentClass = v.isCurrent ? 'is-current' : '';
  const readyClass = v.isReady ? 'is-ready' : v.needsIsolatedInit ? 'is-cockpit-ready' : '';

  // Status badges in card header
  const headBadges = [];
  if (v.isCurrent) headBadges.push(h('span', { class: 'ck-pill current' }, 'Hiện tại'));
  if (v.isReady) headBadges.push(h('span', { class: 'ck-pill ready' }, 'Sẵn sàng'));
  if (v.needsIsolatedInit) {
    headBadges.push(h('span', { class: 'ck-pill ready' }, 'Sẵn sàng (Cockpit)'));
    headBadges.push(h('span', { class: 'ck-pill init-once' }, 'Mở riêng 1 lần'));
  } else if (v.readyState === 'needs_verification') {
    headBadges.push(h('span', { class: 'ck-pill verify' }, 'CẦN XÁC MINH WEB'));
  } else if (!n.loggedIn) {
    headBadges.push(h('span', { class: 'ck-pill offline' }, 'Chưa đăng nhập'));
  } else if (v.readyState === 'exhausted') {
    headBadges.push(h('span', { class: 'ck-pill exhausted' }, 'Hết hạn mức'));
  }
  if (v.planTier) headBadges.push(planBadgeEl(v.planTier));

  // Card body (3 cases per spec)
  let bodyContent = null;
  if (v.readyState === 'needs_verification') {
    const verifyBtn = h('button', { type: 'button', class: 'btn primary small' }, iconSvg('alert'), h('span', { class: 'btn-label' }, 'Xác minh web'));
    verifyBtn.addEventListener('click', () => handleVerifyNickWeb(n, verifyBtn));
    const copyLinkBtn = h('button', { type: 'button', class: 'btn small' }, iconSvg('copy'), h('span', { class: 'btn-label' }, 'Sao chép liên kết xác minh'));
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
      h('div', { class: 'ck-empty-quota' }, 'Chưa có dữ liệu hạn mức')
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
        n.loggedIn
          ? `${v.availModels.length} model sẵn sàng`
          : tx('Chưa đăng nhập hồ sơ này', 'Tài khoản chưa đăng nhập')
      ),
      sampleModels.length
        ? h('div', { class: 'model-pills' }, ...sampleModels.map((nm) => h('span', { class: 'model-pill' }, nm)))
        : h(
            'div',
            { class: 'muted small' },
            n.pinReason || tx('Bấm nút Mở ở góc dưới thẻ để đăng nhập và kích hoạt.', 'Bấm nút Mở bên dưới để đăng nhập.')
          )
    );
  }

  // Card footer: timestamp on left, compact action buttons on right
  const timeText = v.lastSwitchedAt
    ? `Lần chuyển: ${fmtDateTimeCockpit(v.lastSwitchedAt)}`
    : v.lastRefreshedAt
    ? `Lần làm mới: ${fmtDateTimeCockpit(v.lastRefreshedAt)}`
    : tx('Chưa có mốc làm mới', 'Chưa cập nhật');

  const openActLabel = n.loggedIn ? tx('Mở / Kích hoạt hồ sơ này', 'Mở hoặc kích hoạt') : tx('Đăng nhập hồ sơ này', 'Đăng nhập');
  const openActBtn = h(
    'button',
    {
      type: 'button',
      class: 'ck-act-btn ck-icon-btn',
      title: openActLabel,
      'aria-label': openActLabel,
    },
    iconSvg('play')
  );
  openActBtn.addEventListener('click', () => handleLoginNick(n, openActBtn));

  const refreshActLabel = tx('Làm mới hạn mức tài khoản', 'Làm mới hạn mức');
  const refreshActBtn = h(
    'button',
    {
      type: 'button',
      class: 'ck-act-btn ck-icon-btn',
      title: refreshActLabel,
      'aria-label': refreshActLabel,
    },
    iconSvg('refresh')
  );
  refreshActBtn.addEventListener('click', () => handleRefreshSingleNick(n, refreshActBtn));

  const copyActLabel = tx('Sao chép Gmail / thông tin tài khoản', 'Sao chép thông tin tài khoản');
  const copyActBtn = h(
    'button',
    {
      type: 'button',
      class: 'ck-act-btn ck-icon-btn',
      title: copyActLabel,
      'aria-label': copyActLabel,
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

  let verifyOrExtBtn = null;
  if (v.readyState === 'needs_verification') {
    const verifyLabel = tx('Mở trang xác minh tài khoản trên trình duyệt', 'Xác minh tài khoản trên web');
    verifyOrExtBtn = h(
      'button',
      {
        type: 'button',
        class: 'ck-act-btn ck-icon-btn warn',
        title: verifyLabel,
        'aria-label': verifyLabel,
      },
      iconSvg('alert')
    );
    verifyOrExtBtn.addEventListener('click', () => handleVerifyNickWeb(n, verifyOrExtBtn));
  } else if (typeof api.openCockpit === 'function') {
    const extLabel = tx('Mở trong Cockpit Tools', 'Mở Cockpit Tools');
    verifyOrExtBtn = h(
      'button',
      {
        type: 'button',
        class: 'ck-act-btn ck-icon-btn',
        title: extLabel,
        'aria-label': extLabel,
      },
      iconSvg('external')
    );
    verifyOrExtBtn.addEventListener('click', async () => {
      verifyOrExtBtn.disabled = true;
      try {
        const r = await api.openCockpit();
        toast((r && r.hint) || tx('Đã mở Cockpit Tools.', 'Đã mở Cockpit Tools.'));
      } catch (e) {
        toast(e.message || 'Không mở được Cockpit Tools');
      } finally {
        verifyOrExtBtn.disabled = false;
      }
    });
  }

  let deleteActBtn = null;
  if (!n.builtIn) {
    const confirming = S.confirmDeleteNickId === n.id;
    const delLabel = tx('Xoá hồ sơ nick này', 'Xoá hồ sơ');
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
    { class: `ck-card p-${colorKey} ${currentClass} ${readyClass} ${offlineClass}`.trim() },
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
      h('span', { class: 'ck-meta-tag' }, authModeReadable(n.authMode)),
      v.isReady
        ? h(
            'button',
            {
              type: 'button',
              class: 'ck-assign-btn',
              onclick: () => openTaskWithNick(n.id),
            },
            iconSvg('bolt'),
            h('span', {}, 'Giao việc bằng nick này')
          )
        : v.needsIsolatedInit
        ? h(
            'button',
            {
              type: 'button',
              class: 'ck-assign-btn init-win',
              onclick: (e) => handleLoginNick(n, e.currentTarget),
            },
            iconSvg('external'),
            h('span', {}, 'Mở & Ghim cửa sổ riêng')
          )
        : null
    ),
    h('div', { class: 'ck-card-body' }, bodyContent),
    h(
      'div',
      { class: 'ck-card-foot' },
      h('span', { class: 'ck-foot-time', title: timeText }, timeText),
      h('div', { class: 'ck-foot-actions' }, openActBtn, refreshActBtn, copyActBtn, verifyOrExtBtn, deleteActBtn)
    )
  );
  cardEl.style.setProperty('--c', providerColor);
  return cardEl;
}

function renderCockpitOverview() {
  const allViews = S.nicks.map(cockpitNickView);
  renderCockpitReadyBanner(allViews);

  // Sync toolbar active states without recreating inputs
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
    if (S.acctStateFilter === 'ready' && !v.isReady && !v.cockpitReady) return false;
    if (S.acctStateFilter === 'current' && !v.isCurrent) return false;
    if (S.acctStateFilter === 'needs_verification' && v.readyState !== 'needs_verification') return false;
    if (q) {
      const hay = [
        v.email,
        v.primaryTitle,
        v.secondaryLabel,
        v.planTier,
        v.platformLabel,
        authModeReadable(v.nick.authMode),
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
      if (a.isReady !== b.isReady) return a.isReady ? -1 : 1;
      if (a.cockpitReady !== b.cockpitReady) return a.cockpitReady ? -1 : 1;
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (b.totalQuotaScore !== a.totalQuotaScore) return b.totalQuotaScore - a.totalQuotaScore;
      return a.primaryTitle.localeCompare(b.primaryTitle);
    }
    if (S.acctSort === 'recent') {
      if (b.recentEpoch !== a.recentEpoch) return b.recentEpoch - a.recentEpoch;
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return b.totalQuotaScore - a.totalQuotaScore;
    }
    // Default: 'quota' (Theo tổng hạn mức)
    if (b.totalQuotaScore !== a.totalQuotaScore) return b.totalQuotaScore - a.totalQuotaScore;
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (a.isReady !== b.isReady) return a.isReady ? -1 : 1;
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
        h('div', {}, allViews.length ? tx('Không có tài khoản nào khớp bộ lọc hiện tại.', 'Không tìm thấy tài khoản phù hợp.') : tx('Chưa phát hiện hồ sơ tài khoản nào.', 'Chưa có tài khoản.')),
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
      if (typeof api.openCockpit !== 'function') {
        toast(tx('Kênh mở Cockpit Tools sẽ sẵn sàng khi ghép nhánh IPC.', 'Chưa kết nối kênh mở Cockpit Tools.'));
        return;
      }
      cockpitBtn.disabled = true;
      try {
        const r = await api.openCockpit();
        toast((r && r.hint) || tx('Đã mở Cockpit Tools.', 'Đã mở Cockpit Tools.'));
      } catch (e) {
        toast(e.message || 'Không mở được Cockpit Tools');
      } finally {
        cockpitBtn.disabled = false;
      }
    });
  }
}

/* ---------- Khu 2: Dual-slot parallel + nick create ---------- */
function syncNickPresetSelect() {
  const sel = $('#nf-api-preset');
  if (!sel) return;
  const presets = Array.isArray(S.presets) && S.presets.length ? S.presets : DEFAULT_PRESETS;
  const prev = sel.value || 'gemini';
  sel.replaceChildren(...presets.map((p) => h('option', { value: p }, p)));
  sel.value = presets.includes(prev) ? prev : presets[0];
}

function setNickFormMode(mode) {
  const validModes = ['codex-home', 'ag-profile', 'byom-api', 'ag-adc', 'byom-chatgpt'];
  const m = validModes.includes(mode) ? mode : 'codex-home';
  S.nickMode = m;
  document.querySelectorAll('.nick-mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.nickMode === m));
  const desc = $('#nf-desc');
  if (desc) desc.textContent = nickModeDesc(m);
  $('#nf-fields-codex').hidden = m !== 'codex-home';
  $('#nf-fields-agprofile').hidden = m !== 'ag-profile';
  $('#nf-fields-api').hidden = m !== 'byom-api';
  $('#nf-fields-adc').hidden = m !== 'ag-adc';
  $('#nf-fields-pool').hidden = m !== 'byom-chatgpt';
}

function nickQuotaSummary(n) {
  const avail = nickAvailableModels(n);
  const total = (n.models || []).length;
  const countText = `${avail.length}/${total} model`;
  const withPct = avail.filter((m) => m.quotaPercent != null && Number.isFinite(Number(m.quotaPercent)));
  if (withPct.length) {
    const sample = withPct.reduce((min, cur) => (Number(cur.quotaPercent) < Number(min.quotaPercent) ? cur : min), withPct[0]);
    return h(
      'div',
      { class: 'nick-quota' },
      h('span', {}, countText),
      quotaBar(sample.quotaPercent),
      h('span', {}, sample.quotaRemaining ? `5h ${sample.quotaRemaining}` : `${sample.quotaPercent}%`),
      sample.weeklyRemaining ? h('span', {}, `· tuần ${sample.weeklyRemaining}`) : null
    );
  }
  if (avail.length) {
    const sampleNames = avail
      .slice(0, 2)
      .map((m) => m.displayName || m.id)
      .join(', ');
    return h(
      'div',
      { class: 'nick-quota' },
      h('span', {}, countText),
      h('span', {}, `· ${sampleNames}${avail.length > 2 ? ` (+${avail.length - 2})` : ''}`)
    );
  }
  return h(
    'div',
    { class: 'nick-quota' },
    h('span', {}, total ? tx(`0/${total} model còn hạn mức`, `0/${total} model còn lượt`) : tx('Chưa có model', 'Chưa có model khả dụng'))
  );
}

async function handleLoginNick(n, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await api.loginNick(n.id);
    toast((r && (r.hint || r.output)) || (r && r.ok !== false ? tx('Đã mở cửa sổ đăng nhập!', 'Đã mở đăng nhập.') : 'Không mở được đăng nhập.'));
    await refreshStatus();
    setTimeout(refreshStatus, 4500);
  } catch (e) {
    toast(e.message || 'Lỗi khi đăng nhập nick');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function ensureAndLoginSlotNick(spec, btn) {
  if (btn) btn.disabled = true;
  try {
    let target = S.nicks.find((n) => n.id === spec.id);
    if (!target) {
      const cat = await api.saveNick(spec);
      applyNickCatalog(cat);
      target = S.nicks.find((n) => n.id === spec.id) || spec;
    }
    const r = await api.loginNick(target.id);
    toast((r && r.hint) || tx('Đã mở cửa sổ đăng nhập cho Slot #2!', 'Đã mở đăng nhập cho tài khoản thứ 2.'));
    await refreshStatus();
    setTimeout(refreshStatus, 4500);
  } catch (e) {
    toast(e.message || 'Không khởi tạo được nick thứ 2');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderDualAccountsSection() {
  const summary = $('#nick-hub-summary');
  if (summary) {
    const readyCount = pinnableNicks().length;
    summary.replaceChildren(
      badge(`${readyCount} nick sẵn sàng`, readyCount >= 2 ? 'ok' : readyCount ? 'warn' : 'bad'),
      badge(`${S.nicks.length} hồ sơ`, '')
    );
  }

  const dualEl = $('#dual-grid');
  if (!dualEl) return;

  // --- 1. Antigravity (Gemini) Dual Card ---
  const ag1 = findNick('ag-default') || {
    id: 'ag-default',
    label: 'Antigravity #1 (Chính)',
    authMode: 'ag-default',
    loggedIn: false,
    canPin: false,
    models: [],
    availableModels: [],
  };
  const agProfile2 = S.nicks.find((n) => n.authMode === 'ag-profile') || null;
  const agApi2 =
    S.nicks.find((n) => n.authMode === 'byom-api' && (n.provider === 'antigravity' || n.provider === 'gemini') && n.loggedIn) ||
    S.nicks.find((n) => n.authMode === 'byom-api' && (n.provider === 'antigravity' || n.provider === 'gemini') && n.id !== 'byom-api') ||
    null;
  const agAdc2 = S.nicks.find((n) => n.authMode === 'ag-adc') || null;
  const modeNickMap = { 'ag-profile': agProfile2, 'byom-api': agApi2, 'ag-adc': agAdc2 };
  const activeAg2 = modeNickMap[S.agSlot2Mode] || null;
  const anyReadyAg2 = [agProfile2, agApi2, agAdc2].find((n) => isNickReady(n)) || null;
  const bothAgReady = Boolean(isNickReady(ag1) && anyReadyAg2);

  const ag1Btn = h(
    'button',
    { type: 'button', class: 'btn small' },
    ag1.loggedIn ? tx('Mở / Đổi Acc AG #1', 'Mở AG #1') : tx('Đăng nhập AG #1', 'Đăng nhập AG #1')
  );
  ag1Btn.addEventListener('click', () => handleLoginNick(ag1, ag1Btn));

  let ag2ActionArea = null;
  if (S.agSlot2Mode === 'ag-profile') {
    const targetNick = agProfile2 || {
      id: 'ag-slot-2',
      label: 'Antigravity #2 (Song song)',
      provider: 'antigravity',
      authMode: 'ag-profile',
    };
    const openBtn = h(
      'button',
      { type: 'button', class: 'btn primary small' },
      agProfile2 && agProfile2.loggedIn
        ? tx('Mở Cửa sổ AG #2 (Đang song song)', 'Mở Cửa sổ AG #2')
        : tx('Mở & Đăng nhập Google Acc #2 (Cửa sổ riêng)', 'Mở & Đăng nhập AG #2')
    );
    openBtn.addEventListener('click', () => ensureAndLoginSlotNick(targetNick, openBtn));
    ag2ActionArea = h(
      'div',
      { class: 'slot-inline-form' },
      h(
        'div',
        { class: 'muted small' },
        tx(
          'Mở một cửa sổ Antigravity thứ 2 độc lập (--user-data-dir riêng) để đăng nhập Google Acc #2 và chạy song song.',
          'Khởi chạy cửa sổ Antigravity độc lập thứ 2 để đăng nhập tài khoản Google thứ 2 và sử dụng song song.'
        )
      ),
      agProfile2 ? nickQuotaSummary(agProfile2) : null,
      h('div', { class: 'row' }, openBtn)
    );
  } else if (S.agSlot2Mode === 'byom-api') {
    const modelInput = h('input', {
      class: 'mono',
      value: 'gemini-2.5-pro',
      placeholder: 'gemini-2.5-pro / gemini-2.5-flash',
    });
    const keyInput = h('input', {
      type: 'password',
      placeholder: tx('Dán API Key Google AI Studio của Acc #2', 'Nhập Gemini API Key của Acc #2'),
      autocomplete: 'off',
    });
    const getKeyBtn = h('button', { type: 'button', class: 'btn ghost small' }, tx('Lấy key AI Studio', 'Mở AI Studio'));
    getKeyBtn.addEventListener('click', () => {
      if (typeof api.openAiStudioKeyPage === 'function') api.openAiStudioKeyPage();
    });
    const saveApiBtn = h('button', { type: 'button', class: 'btn primary small' }, tx('Lưu & Ghim Gemini #2', 'Lưu Gemini #2'));
    saveApiBtn.addEventListener('click', async () => {
      const mVal = modelInput.value.trim() || 'gemini-2.5-pro';
      const rawKey = keyInput.value.trim();
      if (!rawKey || rawKey.length < 8) {
        toast(tx('Nhập API key hợp lệ (tối thiểu 8 ký tự).', 'Nhập API key hợp lệ.'));
        keyInput.focus();
        return;
      }
      keyInput.value = '';
      saveApiBtn.disabled = true;
      try {
        const id = agApi2 ? agApi2.id : 'ag-gemini-2';
        const cat = await api.saveNick({
          id,
          label: 'Gemini #2 (Song song)',
          provider: 'antigravity',
          authMode: 'byom-api',
          preset: 'gemini',
          defaultModel: mVal,
          byomProviderId: id,
          apiKey: rawKey,
        });
        applyNickCatalog(cat);
        toast(tx('Đã lưu Gemini #2! Giao chung 1 phiên /swarm với Acc #1 được ngay.', 'Đã lưu Gemini #2 song song.'));
        await refreshStatus();
      } catch (e) {
        toast(e.message || 'Không lưu được Gemini #2');
      } finally {
        keyInput.value = '';
        saveApiBtn.disabled = false;
      }
    });
    ag2ActionArea = h(
      'div',
      { class: 'slot-inline-form' },
      h(
        'div',
        { class: 'muted small' },
        tx(
          'Dùng API Key từ Google AI Studio của nick Google thứ 2 để gọi song song ngay trong cùng 1 phiên /swarm.',
          'Dùng Gemini API Key từ tài khoản Google thứ 2 để chạy song song ngay trong cùng một phiên /swarm.'
        )
      ),
      agApi2 ? nickQuotaSummary(agApi2) : null,
      h('div', { class: 'form' }, modelInput, keyInput),
      h('div', { class: 'row' }, saveApiBtn, getKeyBtn)
    );
  } else {
    const gcpInput = h('input', {
      class: 'mono',
      value: (agAdc2 && agAdc2.gcpProject) || '',
      placeholder: 'GCP Project ID (VD: my-gemini-proj-2)',
    });
    const adcBtn = h('button', { type: 'button', class: 'btn primary small' }, tx('Lưu & Login ADC #2', 'Đăng nhập ADC #2'));
    adcBtn.addEventListener('click', async () => {
      const gcp = gcpInput.value.trim();
      if (!gcp) {
        toast(tx('Điền GCP Project ID trước.', 'Nhập GCP Project ID.'));
        gcpInput.focus();
        return;
      }
      await ensureAndLoginSlotNick(
        {
          id: (agAdc2 && agAdc2.id) || 'ag-adc-2',
          label: 'Antigravity ADC #2',
          provider: 'antigravity',
          authMode: 'ag-adc',
          gcpProject: gcp,
        },
        adcBtn
      );
    });
    ag2ActionArea = h(
      'div',
      { class: 'slot-inline-form' },
      h('div', { class: 'muted small' }, tx('Chạy agy -p độc lập qua CLOUDSDK_CONFIG riêng (cần cài sẵn gcloud CLI).', 'Cô lập qua CLOUDSDK_CONFIG và GCP Project riêng.')),
      agAdc2 ? nickQuotaSummary(agAdc2) : null,
      gcpInput,
      h('div', { class: 'row' }, adcBtn)
    );
  }

  const ag1View = cockpitNickView(ag1);
  const activeAg2View = activeAg2 ? cockpitNickView(activeAg2) : null;

  const agDualCard = h(
    'div',
    { class: 'dual-card p-gemini' },
    h(
      'div',
      { class: 'dual-card-head' },
      h('b', {}, 'Antigravity (Gemini) · 2 Acc Song Song'),
      bothAgReady
        ? badge(tx('2/2 acc sẵn sàng', '2/2 sẵn sàng'), 'ok')
        : ag1.loggedIn
        ? badge(tx('1/2 acc đã đăng nhập', '1/2 đã đăng nhập'), 'warn')
        : badge(tx('0/2 acc', 'chưa đăng nhập'), 'bad')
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
          h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, ag1View.primaryTitle || 'Antigravity #1')),
          badge(ag1.loggedIn ? tx('Sẵn sàng', 'Đã đăng nhập') : tx('Chưa đăng nhập', 'Chưa đăng nhập'), ag1.loggedIn ? 'ok' : 'bad')
        ),
        h('div', { class: 'nick-meta' }, nickQuotaSummary(ag1), ag1Btn)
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
            h('span', {}, (activeAg2View && activeAg2View.primaryTitle) || 'Antigravity / Gemini #2')
          ),
          activeAg2 && isNickReady(activeAg2)
            ? badge(tx('Sẵn sàng song song', 'Sẵn sàng'), 'ok')
            : badge(tx('Chọn phương thức bên dưới', 'Chưa cấu hình Acc #2'), 'warn')
        ),
        h(
          'div',
          { class: 'slot-subtabs' },
          [
            ['ag-profile', tx('Cửa sổ AG #2 riêng', 'Cửa sổ AG #2')],
            ['byom-api', tx('API Key Gemini #2', 'API Key Gemini')],
            ['ag-adc', 'Google ADC #2'],
          ].map(([mKey, mLbl]) =>
            h(
              'button',
              {
                type: 'button',
                class: `slot-tab ${S.agSlot2Mode === mKey ? 'active' : ''}`,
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

  // --- 2. Codex (OpenAI) Dual Card ---
  const cx1 = findNick('codex-default') || {
    id: 'codex-default',
    label: 'Codex #1 (Chính)',
    provider: 'codex',
    authMode: 'codex-default',
    loggedIn: Boolean(S.status && S.status.codex && S.status.codex.loggedIn),
    canPin: Boolean(S.status && S.status.codex && S.status.codex.loggedIn),
    models: [],
    availableModels: [],
  };
  const cx2 = S.nicks.find((n) => n.id === 'codex-slot-2') || S.nicks.find((n) => n.authMode === 'codex-home') || null;
  const bothCxReady = Boolean(isNickReady(cx1) && cx2 && isNickReady(cx2));
  const cx1View = cockpitNickView(cx1);
  const cx2View = cx2 ? cockpitNickView(cx2) : null;

  const cx1Btn = h(
    'button',
    { type: 'button', class: 'btn small' },
    cx1.loggedIn ? tx('Đổi / Đăng nhập lại Codex #1', 'Đăng nhập lại Codex #1') : tx('Đăng nhập Codex #1', 'Đăng nhập Codex #1')
  );
  cx1Btn.addEventListener('click', () => handleLoginNick(cx1, cx1Btn));

  const cx2Spec = cx2 || {
    id: 'codex-slot-2',
    label: 'Codex #2 (Song song)',
    provider: 'codex',
    authMode: 'codex-home',
  };
  const cx2Btn = h(
    'button',
    { type: 'button', class: 'btn primary small' },
    cx2 && cx2.loggedIn ? tx('Đổi / Đăng nhập lại Codex #2', 'Đăng nhập lại Codex #2') : tx('Đăng nhập Codex #2 (Song song)', 'Đăng nhập Codex #2')
  );
  cx2Btn.addEventListener('click', () => ensureAndLoginSlotNick(cx2Spec, cx2Btn));

  const cxDualCard = h(
    'div',
    { class: 'dual-card p-codex' },
    h(
      'div',
      { class: 'dual-card-head' },
      h('b', {}, 'Codex (OpenAI) · 2 Acc Song Song'),
      bothCxReady
        ? badge(tx('2/2 acc sẵn sàng', '2/2 sẵn sàng'), 'ok')
        : cx1.loggedIn || (cx2 && cx2.loggedIn)
        ? badge(tx('1/2 acc đã đăng nhập', '1/2 đã đăng nhập'), 'warn')
        : badge(tx('0/2 acc', 'chưa đăng nhập'), 'bad')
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
          h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, cx1View.primaryTitle || 'Codex #1 (Chính)')),
          badge(cx1.loggedIn ? tx('Sẵn sàng', 'Đã đăng nhập') : tx('Chưa đăng nhập', 'Chưa đăng nhập'), cx1.loggedIn ? 'ok' : 'bad')
        ),
        h(
          'div',
          { class: 'muted small' },
          tx('Dùng phiên ~/.codex gốc trên máy (dùng chung cho Codex CLI & review MCP).', 'Phiên đăng nhập Codex CLI mặc định (~/.codex).')
        ),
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
            h('span', {}, (cx2View && cx2View.primaryTitle) || 'Codex #2 (Song song)')
          ),
          cx2 && isNickReady(cx2)
            ? badge(tx('Sẵn sàng song song', 'Sẵn sàng'), 'ok')
            : badge(tx('Chưa đăng nhập Acc #2', 'Chưa đăng nhập'), 'warn')
        ),
        h(
          'div',
          { class: 'slot-inline-form' },
          h(
            'div',
            { class: 'muted small' },
            tx(
              'Cô lập bằng thư mục CODEX_HOME riêng (~/.agy-team/nicks/codex-slot-2), chạy song song cùng lúc với Codex #1.',
              'Cô lập xác thực qua thư mục CODEX_HOME riêng để chạy song song với Codex #1.'
            )
          ),
          cx2 ? nickQuotaSummary(cx2) : null,
          h('div', { class: 'row' }, cx2Btn)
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
    const cat = await api.deleteNick(n.id);
    applyNickCatalog(cat);
    renderCockpitOverview();
    renderDualAccountsSection();
    if (S.current) renderAgents();
    renderBoard();
    toast(tx(`Đã xoá hồ sơ "${n.label}".`, `Đã xoá nick "${n.label}"`));
  } catch (e) {
    toast(e.message || 'Không xoá được nick');
  } finally {
    btn.disabled = false;
  }
}

function initNickForm() {
  document.querySelectorAll('.nick-mode-btn').forEach((b) =>
    b.addEventListener('click', () => setNickFormMode(b.dataset.nickMode))
  );
  setNickFormMode(S.nickMode);
  syncNickPresetSelect();

  $('#nf-codex-btn').addEventListener('click', async () => {
    const labelInput = $('#nf-codex-label');
    const label = labelInput.value.trim();
    if (!label) {
      toast(tx('Đặt tên cho nick Codex phụ trước.', 'Nhập tên hiển thị cho nick Codex.'));
      labelInput.focus();
      return;
    }
    const btn = $('#nf-codex-btn');
    btn.disabled = true;
    try {
      const id = makeNickId('codex', label);
      const cat = await api.saveNick({ id, label, provider: 'codex', authMode: 'codex-home' });
      applyNickCatalog(cat);
      labelInput.value = '';
      renderCockpitOverview();
      renderDualAccountsSection();
      const lr = await api.loginNick(id);
      toast((lr && lr.hint) || 'Đã tạo nick Codex độc lập và mở cửa sổ đăng nhập.');
      await refreshStatus();
      setTimeout(refreshStatus, 4000);
    } catch (e) {
      toast(e.message || 'Không tạo được nick Codex');
    } finally {
      btn.disabled = false;
    }
  });

  $('#nf-agprofile-btn').addEventListener('click', async () => {
    const labelInput = $('#nf-agprofile-label');
    const label = labelInput.value.trim();
    if (!label) {
      toast(tx('Đặt tên cho cửa sổ Antigravity phụ trước.', 'Nhập tên cửa sổ Antigravity riêng.'));
      labelInput.focus();
      return;
    }
    const btn = $('#nf-agprofile-btn');
    btn.disabled = true;
    try {
      const id = makeNickId('agwin', label);
      const cat = await api.saveNick({ id, label, provider: 'antigravity', authMode: 'ag-profile' });
      applyNickCatalog(cat);
      labelInput.value = '';
      renderCockpitOverview();
      renderDualAccountsSection();
      const lr = await api.loginNick(id);
      toast((lr && lr.hint) || 'Đã mở cửa sổ Antigravity độc lập.');
      await refreshStatus();
      setTimeout(refreshStatus, 4500);
    } catch (e) {
      toast(e.message || 'Không tạo được cửa sổ Antigravity riêng');
    } finally {
      btn.disabled = false;
    }
  });

  $('#nf-api-btn').addEventListener('click', async () => {
    const labelInput = $('#nf-api-label');
    const presetSel = $('#nf-api-preset');
    const modelInput = $('#nf-api-model');
    const keyInput = $('#nf-api-key');

    const label = labelInput.value.trim();
    const preset = presetSel.value || 'gemini';
    const defaultModel = modelInput.value.trim();
    const apiKey = keyInput.value.trim();

    if (!label) {
      toast(tx('Đặt tên cho nick API Key trước.', 'Nhập tên hiển thị cho nick API Key.'));
      labelInput.focus();
      return;
    }
    if (!defaultModel) {
      toast(tx('Điền tên Model mặc định (VD: gemini-2.5-pro).', 'Nhập Model mặc định.'));
      modelInput.focus();
      return;
    }
    if (!apiKey || apiKey.length < 8) {
      toast(tx('API key phải dài ít nhất 8 ký tự.', 'Nhập API key hợp lệ.'));
      keyInput.focus();
      return;
    }

    keyInput.value = '';
    const btn = $('#nf-api-btn');
    btn.disabled = true;
    try {
      const id = makeNickId('api', label);
      const provider = preset === 'anthropic' ? 'claude' : preset === 'openai' ? 'chatgpt' : 'antigravity';
      const cat = await api.saveNick({
        id,
        label,
        provider,
        authMode: 'byom-api',
        preset,
        defaultModel,
        byomProviderId: id,
        apiKey,
      });
      applyNickCatalog(cat);
      labelInput.value = '';
      modelInput.value = '';
      toast(tx('Đã lưu nick API Key riêng!', 'Đã thêm nick API Key riêng.'));
      await refreshStatus();
    } catch (e) {
      toast(e.message || 'Không lưu được nick API Key');
    } finally {
      keyInput.value = '';
      btn.disabled = false;
    }
  });

  $('#nf-adc-btn').addEventListener('click', async () => {
    const labelInput = $('#nf-adc-label');
    const projInput = $('#nf-adc-project');
    const label = labelInput.value.trim();
    const gcpProject = projInput.value.trim();
    if (!label) {
      toast(tx('Đặt tên cho nick ADC trước.', 'Nhập tên nick Google Cloud ADC.'));
      labelInput.focus();
      return;
    }
    if (!gcpProject || !/^[a-z0-9][a-z0-9.:_-]{1,80}$/i.test(gcpProject)) {
      toast(tx('GCP Project ID chưa đúng định dạng.', 'Nhập GCP Project ID hợp lệ.'));
      projInput.focus();
      return;
    }
    const btn = $('#nf-adc-btn');
    btn.disabled = true;
    try {
      const id = makeNickId('adc', label);
      const cat = await api.saveNick({
        id,
        label,
        provider: 'antigravity',
        authMode: 'ag-adc',
        gcpProject,
      });
      applyNickCatalog(cat);
      labelInput.value = '';
      projInput.value = '';
      renderCockpitOverview();
      renderDualAccountsSection();
      const lr = await api.loginNick(id);
      toast((lr && lr.hint) || 'Đã tạo nick ADC.');
      await refreshStatus();
      setTimeout(refreshStatus, 4000);
    } catch (e) {
      toast(e.message || 'Không tạo được nick ADC');
    } finally {
      btn.disabled = false;
    }
  });

  $('#nf-pool-btn').addEventListener('click', async () => {
    const btn = $('#nf-pool-btn');
    btn.disabled = true;
    try {
      await api.loginChatGPT();
      toast(tx('Đã mở trình duyệt đăng nhập ChatGPT. Xong bấm "Làm mới" ở thanh trên.', 'Đã mở đăng nhập ChatGPT vào pool agy-byom.'));
      setTimeout(refreshStatus, 5000);
    } catch (e) {
      toast(e.message || 'Không mở được đăng nhập ChatGPT');
    } finally {
      btn.disabled = false;
    }
  });
}

/* ---------- Khu 3: System surface cards ---------- */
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
        h('span', {}, g.quotaRemaining || '?'),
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

const SURFACES = [
  ['ide', 'IDE'],
  ['agent', 'App'],
  ['cli', 'CLI'],
];

function surfaceRow(provider, state, info = {}) {
  const s = state || {};
  return h(
    'div',
    { class: 'surfaces' },
    SURFACES.map(([key, label]) => {
      const done = Boolean(s[key]);
      const btn = h(
        'button',
        {
          type: 'button',
          class: `surface ${done ? 'done' : ''}`,
          title: done ? `${label}: đã đăng nhập (bấm để đăng nhập lại)` : `Đăng nhập ${label}`,
        },
        h('span', { class: 'surface-label' }, label),
        h('span', { class: 'surface-state' }, done ? tx('Đã login', 'Đã đăng nhập') : tx('Đăng nhập', 'Đăng nhập'))
      );
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const r = await api.surfaceLogin(provider, key, { ...info, forceRelogin: done });
          toast(r.hint || 'Đã mở cửa sổ đăng nhập');
        } catch (e) {
          toast(e.message);
        } finally {
          btn.disabled = false;
          setTimeout(refreshStatus, 4000);
        }
      });
      return btn;
    })
  );
}

async function renderAccounts() {
  const timeEl = $('#models-time');
  if (timeEl) {
    timeEl.textContent = S.capturedAt
      ? `${tx('Lần làm mới:', 'Cập nhật lúc:')} ${fmtDateTimeCockpit(S.capturedAt)}`
      : tx('Chưa có mốc làm mới hạn mức', 'Chưa có dữ liệu hạn mức');
  }
  const presets = await ensurePresets();
  renderCockpitOverview();
  renderDualAccountsSection();

  const st = S.status;
  const grid = $('#acct-grid');
  if (!st) {
    grid.replaceChildren(h('div', { class: 'muted' }, tx('Đang quét trạng thái máy...', 'Đang kiểm tra...')));
    return;
  }
  const sf = st.surfaces || {};
  const by = st.byomAccounts || { ok: false, accounts: [], error: 'Chưa có dữ liệu' };
  const gptAccounts = by.ok ? by.accounts : [];
  const gptModels = S.models.filter((m) => m.provider === 'gpt');
  const gemModels = S.models.filter((m) => m.provider === 'gemini' && !m.id.startsWith('byom/'));
  const claudeAg = S.models.filter((m) => m.provider === 'claude' && !m.id.startsWith('byom/'));
  const claudeByom = S.models.filter((m) => m.provider === 'claude' && m.id.startsWith('byom/'));
  const allDone = (o) => o && o.ide && o.agent && o.cli;
  const anyDone = (o) => o && (o.ide || o.agent || o.cli);
  const headBadge = (o) =>
    allDone(o)
      ? badge(tx('Đủ 3 bề mặt', 'Đủ 3 nơi'), 'ok')
      : anyDone(o)
      ? badge(tx('Đã login 1 phần', 'Thiếu nơi'), 'warn')
      : badge(tx('Chưa đăng nhập', 'Chưa đăng nhập'), 'bad');

  const gptFamilies = [...new Set(gptModels.map((m) => m.displayName.replace(/\s*\([^)]+\)\s*$/, '').trim()))];
  const gpt = acctCard(
    'gpt',
    'ChatGPT Pool (agy-byom)',
    headBadge(sf.chatgpt),
    surfaceRow('chatgpt', sf.chatgpt, { connected: Boolean(sf.chatgpt && sf.chatgpt.connected) }),
    h(
      'div',
      { class: 'lines' },
      gptAccounts.length
        ? gptAccounts.map((a) =>
            h(
              'div',
              { class: 'line' },
              h('span', { class: 'grow', title: a.email }, `${a.email} · ${a.planType}`),
              badge(a.active ? tx('đang dùng', 'đang dùng') : a.status, a.status === 'connected' ? 'ok' : 'warn'),
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn ghost small',
                  onclick: () => acctAction(a.status === 'connected' && a.active ? 'disable' : 'enable', a.id),
                },
                a.active ? 'Tắt' : 'Bật'
              )
            )
          )
        : h('div', { class: 'muted small' }, by.ok ? 'Chưa có nick nào trong pool.' : by.error)
    ),
    gptFamilies.length ? h('div', { class: 'model-pills' }, gptFamilies.slice(0, 6).map((f) => h('span', { class: 'model-pill' }, f))) : null,
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small', onclick: () => runAction(api.loginChatGPT, 'Đã mở cửa sổ đăng nhập ChatGPT.') }, '+ Thêm nick GPT vào Pool'))
  );

  const agCard = acctCard(
    'gemini',
    'Antigravity Gốc (Google)',
    headBadge(sf.antigravity),
    surfaceRow('antigravity', sf.antigravity),
    h('div', { class: 'small muted' }, tx('Hạn mức Gemini trên phiên chính', 'Hạn mức Gemini')),
    quotaLines(gemModels)
  );

  const claudeCard = acctCard(
    'claude',
    'Claude',
    headBadge(sf.claude),
    surfaceRow('claude', sf.claude),
    h('div', { class: 'muted small' }, tx('Đi kèm gói Antigravity hoặc gắn thêm API key riêng bên dưới.', 'Chạy qua Antigravity hoặc API key BYOM.')),
    quotaLines(claudeAg),
    claudeByom.length ? [h('div', { class: 'small' }, 'Qua API key riêng'), quotaLines(claudeByom)] : null,
    providerForm('anthropic', 'claude-opus-5.5', presets)
  );

  const cx = st.codex || {};
  const codexMcp = st.codexMcp || {};
  const codexCard = acctCard(
    'codex',
    'Codex CLI & MCP',
    headBadge(sf.codex),
    surfaceRow('codex', sf.codex, { ideInstalled: Boolean(sf.codex && sf.codex.ideInstalled) }),
    h(
      'div',
      { class: 'lines' },
      h('div', { class: 'line' }, h('span', {}, 'Bản CLI'), h('span', { class: 'muted' }, cx.version || '—')),
      h(
        'div',
        { class: 'line' },
        h('span', {}, 'MCP soi code trong AG'),
        badge(codexMcp.ok ? `${codexMcp.toolCount} tool` : 'chưa bật', codexMcp.ok ? 'ok' : 'bad')
      )
    )
  );

  const gh = st.gh || {};
  const ghCard = acctCard(
    'github',
    'GitHub',
    gh.loggedIn ? badge(gh.account || 'đã đăng nhập', 'ok') : headBadge(sf.github),
    surfaceRow('github', sf.github),
    h(
      'div',
      { class: 'muted small' },
      gh.loggedIn
        ? tx('Đã kết nối GitHub CLI — Văn phòng 3D đẩy PR & kéo repo sẵn sàng.', 'GitHub CLI đã kết nối.')
        : tx('Bấm ô CLI để đăng nhập GitHub cho Văn phòng 3D.', 'Bấm CLI để đăng nhập GitHub CLI.')
    )
  );

  const otherCard = acctCard(
    'other',
    tx('Provider khác (OpenRouter, DeepSeek...)', 'Nhà cung cấp khác'),
    badge('API key'),
    h('div', { class: 'muted small' }, tx('Nạp thẳng qua agy-byom, app không giữ key trong file.', 'Thêm qua gateway agy-byom.')),
    providerForm(null, '', presets)
  );

  grid.replaceChildren(agCard, gpt, codexCard, claudeCard, ghCard, otherCard);
}

function providerForm(fixedPreset, defaultModel, presets = []) {
  const presetSel = fixedPreset ? null : h('select', {}, presets.filter((p) => p !== 'anthropic').map((p) => h('option', { value: p }, p)));
  const model = h('input', { placeholder: 'Model ID', value: defaultModel, class: 'mono' });
  const key = h('input', { type: 'password', placeholder: 'API key', autocomplete: 'off' });
  const btn = h('button', { type: 'button', class: 'btn small' }, fixedPreset ? 'Thêm key Anthropic' : 'Thêm provider');
  btn.addEventListener('click', async () => {
    const preset = fixedPreset || (presetSel ? presetSel.value : 'gemini');
    const modelVal = model.value.trim();
    const rawKey = key.value.trim();
    if (!modelVal) {
      toast('Nhập Model ID.');
      model.focus();
      return;
    }
    if (!rawKey || rawKey.length < 8) {
      toast('Nhập API key hợp lệ (ít nhất 8 ký tự).');
      key.focus();
      return;
    }
    key.value = '';
    btn.disabled = true;
    try {
      const label = `${preset} · ${modelVal}`;
      const id = makeNickId('api', label);
      const provider = preset === 'anthropic' ? 'claude' : preset === 'openai' ? 'chatgpt' : 'antigravity';
      const cat = await api.saveNick({
        id,
        label,
        provider,
        authMode: 'byom-api',
        preset,
        defaultModel: modelVal,
        byomProviderId: id,
        apiKey: rawKey,
      });
      applyNickCatalog(cat);
      toast(tx(`Đã thêm nick API "${label}"!`, `Đã thêm hồ sơ "${label}".`));
      await refreshStatus();
    } catch (e) {
      toast(e.message);
    } finally {
      key.value = '';
      btn.disabled = false;
    }
  });
  return h('div', { class: 'form' }, presetSel, h('div', { class: presetSel ? '' : 'full' }, model), h('div', { class: 'full' }, key), h('div', { class: 'full' }, btn));
}

async function runAction(fn, okMsg) {
  try {
    await fn();
    toast(okMsg);
  } catch (e) {
    toast(e.message);
  }
}

async function acctAction(action, id) {
  try {
    const r = await api.chatgptAction(action, id);
    toast(r.ok ? tx('Đã cập nhật trạng thái nick.', 'Đã cập nhật nick') : `Lỗi: ${r.output}`);
    await refreshStatus();
  } catch (e) {
    toast(e.message);
  }
}

async function refreshModels() {
  const btn = $('#btn-refresh-models');
  if (btn) btn.disabled = true;
  try {
    const r = await api.refreshModelsLive();
    toast(tx(`Đã làm mới hạn mức (${r.count} model sẵn sàng)!`, `Đã cập nhật lượt dùng (${r.count} model)`));
  } catch (e) {
    const fallbackPrompt = await api.refreshModelsPrompt();
    await writeClipboardReliable(fallbackPrompt);
    toast(tx(`Không quét trực tiếp được (${e.message}), đã copy prompt nhờ AG quét giúp.`, 'Đã copy prompt cập nhật model.'));
  } finally {
    if (btn) btn.disabled = false;
  }
  await refreshStatus();
}

/* ---------- theme picker ---------- */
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
      if (open) api.officeHide();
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

/* ---------- data & init ---------- */
async function loadTasks() {
  S.tasks = await api.listTasks();
  renderBoard();
}

async function refreshStatus() {
  try {
    S.status = await api.statusAll();
    const m = await api.loadModels({ byom: S.status.byomAccounts });
    S.models = m.models;
    S.available = m.available;
    S.capturedAt = m.capturedAt;
    await loadNickCatalog();
    renderBoard();
    if (S.view === 'accounts') renderAccounts();
    if (S.current) {
      $('#d-avail').textContent = availSummaryText();
      const agentsBox = $('#d-agents');
      if (agentsBox && !agentsBox.contains(document.activeElement)) {
        if (!S.dirty) ensureAgentNickDefaults(S.current);
        renderAgents();
      } else {
        renderReadyNicksQuickBar();
      }
      syncAg2CopyButton();
    }
  } catch {
    // ignore transient status errors
  }
}

async function init() {
  try {
    const savedLang = localStorage.getItem('agy_lang_vibe');
    if (savedLang === 'std' || savedLang === 'genz') S.lang = savedLang;
  } catch {
    // ignore
  }

  document.querySelectorAll('.tab-btn').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.view !== S.view && !$('#drawer-backdrop').hidden && !confirmDiscardIfDirty()) return;
      view(b.dataset.view);
    })
  );

  $('#btn-lang').addEventListener('click', () => {
    setLang(S.lang === 'genz' ? 'std' : 'genz');
    toast(S.lang === 'genz' ? 'Đã bật bản Việt hoá phong cách GenZ!' : 'Đã chuyển về câu chữ tiêu chuẩn.');
  });

  $('#btn-new').addEventListener('click', () => {
    if (!confirmDiscardIfDirty()) return;
    api.officeHide();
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
    const p = await api.chooseProject($('#d-project').value);
    if (p && p !== $('#d-project').value) {
      $('#d-project').value = p;
      if (S.current) S.current.project = p;
      setDirty(true);
      loadAgConversations(p);
    }
  });

  $('#d-pick-conv-file').addEventListener('click', async () => {
    if (typeof api.pickConversation !== 'function' || !S.current) return;
    const picked = await api.pickConversation($('#d-project').value);
    if (picked && picked.conversationId) {
      $('#d-project').value = picked.project;
      S.current.project = picked.project;
      S.current.chatMode = 'existing';
      S.current.conversationId = picked.conversationId;
      setDirty(true);
      await loadAgConversations(picked.project);
      renderConvSelector();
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
    runAction(api.openAntigravity, tx('Đã gọi mở Antigravity!', 'Đã mở Antigravity'));
  });

  $('#d-link').addEventListener('change', (e) => {
    if (!S.current) return;
    const chosen = e.target.value;
    S.current.conversationId = chosen || null;
    S.current.chatMode = 'existing';
    setDirty(true);
    renderConvSelector();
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
  if (typeof api.onOverlayChanged === 'function') {
    api.onOverlayChanged((st) => {
      S.overlay = st || { enabled: false, visible: false };
      syncOverlayBtn();
    });
  }
  if (typeof api.overlayStatus === 'function') {
    api.overlayStatus().then((st) => {
      S.overlay = st || { enabled: false, visible: false };
      syncOverlayBtn();
    }).catch(() => {});
  }
  $('#office-toggle').addEventListener('click', toggleOffice);
  $('#office-mouse-btn').addEventListener('click', toggleOfficeMouseMode);
  $('#office-reload').addEventListener('click', () => api.officeReload());
  $('#office-ext').addEventListener('click', () => api.officeOpenExternal());
  $('#office-pw').addEventListener('click', async () =>
    toast((await api.officeCopyPassword()) ? tx('Đã copy pass văn phòng!', 'Đã copy mật khẩu văn phòng') : 'Chưa có mật khẩu')
  );
  $('#office-floor-btn').addEventListener('click', async () => {
    const f = await api.officeChooseFloor();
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
  initCockpitToolbar();
  initNickForm();
  ensurePresets();
  applyLangUI();
  view('board');

  S.ag = await api.agInfo();
  updateConnLabel();
  await Promise.all([loadTasks(), loadAgConversations(S.ag.conversationsDir), refreshStatus()]);
  window.__agyInitReady = true;
  try {
    await api.refreshModelsLive();
    await refreshStatus();
  } catch {
    // keep cached models snapshot
  }
  setInterval(refreshStatus, 60000);
  setInterval(() => api.refreshModelsLive().then(refreshStatus).catch(() => {}), 120000);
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
