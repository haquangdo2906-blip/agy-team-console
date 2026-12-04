'use strict';

/* global api */ // exposed by preload via contextBridge as window.api
const $ = (s) => document.querySelector(s);

const S = {
  view: 'board',
  tasks: [],
  models: [],
  available: [],
  nicks: [],
  availableNickModels: [],
  presets: null,
  presetsPromise: null,
  capturedAt: null,
  status: null,
  ag: { connected: false },
  current: null, // task being edited (copy)
  drawerToken: 0,
  editRev: 0,
  dirty: false,
  dispatching: false,
  saving: false,
  confirmDeleteId: null,
  confirmDeleteNickId: null,
  nickMode: 'codex-home',
  lastSeq: 0,
  chatPollToken: 0,
  timers: {},
};

const PROVIDER = { gpt: 'GPT', gemini: 'Gemini', claude: 'Claude', other: 'Khác' };
const NICK_PROVIDER_LABEL = {
  antigravity: 'Antigravity',
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  codex: 'Codex',
  gpt: 'GPT',
  gemini: 'Gemini',
  other: 'Khác',
};
const NICK_MODE_DESC = {
  'codex-home': 'Nick ChatGPT / Codex độc lập (nhiều nick chạy song song qua CODEX_HOME riêng).',
  'byom-api': 'Nick API Key riêng (Gemini / Claude / OpenAI / OpenRouter… ghim qua route model riêng).',
  'ag-adc': 'Nick Google Cloud ADC (cô lập xác thực và hạn mức theo GCP Project riêng).',
  'byom-chatgpt': 'Mở đăng nhập thêm nick ChatGPT vào pool agy-byom (chuyển active nhanh cho toàn IDE/CLI).',
};
const DEFAULT_PRESETS = ['gemini', 'anthropic', 'openai', 'openrouter', 'deepseek', 'groq', 'together', 'fireworks', 'qwen', 'zai', 'kimi'];

/* ---------- helpers ---------- */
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
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

function providerOf(id) {
  const s = String(id || '').toLowerCase();
  if (s.includes('gpt')) return 'gpt';
  if (s.includes('gemini')) return 'gemini';
  if (s.includes('claude') || s.includes('opus') || s.includes('sonnet')) return 'claude';
  return 'other';
}

function nickProviderLabel(p) {
  return NICK_PROVIDER_LABEL[p] || p || 'Khác';
}

function nickColorKey(nick) {
  if (!nick) return 'other';
  if (nick.authMode === 'codex-home' || nick.provider === 'codex') return 'codex';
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
  return (nick.models || []).filter((m) => (m.quotaPercent == null || m.quotaPercent > 0) && (m.weeklyPercent == null || m.weeklyPercent > 0));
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
  return S.nicks.filter((n) => n && n.loggedIn && n.canPin);
}

function unambiguousNickForModel(modelId) {
  if (!modelId) return '';
  const owners = S.nicks.filter(
    (n) => n && ((n.models || []).some((m) => m.id === modelId) || (n.availableModels || []).some((m) => m.id === modelId))
  );
  if (owners.length !== 1) return '';
  return owners[0].loggedIn && owners[0].canPin ? owners[0].id : '';
}

function defaultFirstNickId() {
  const pinnable = pinnableNicks();
  const withQuota = pinnable.find((n) => nickAvailableModels(n).length > 0);
  if (withQuota) return withQuota.id;
  return pinnable[0] ? pinnable[0].id : '';
}

function shortNickLabel(nickOrId) {
  if (!nickOrId) return '';
  const n = typeof nickOrId === 'object' ? nickOrId : findNick(nickOrId);
  if (!n || !n.label) return String(nickOrId);
  let s = String(n.label).trim();
  if (s === 'Antigravity Chính') return 'AG Chính';
  s = s.replace(/\s*\([^)]*\)\s*$/, '').trim() || s;
  if (s.includes('@')) s = s.split('@')[0];
  return s.length > 18 ? `${s.slice(0, 17)}…` : s;
}

function pinModeShort(nick) {
  if (!nick) return '';
  switch (nick.authMode) {
    case 'codex-home':
      return 'CODEX_HOME riêng';
    case 'byom-chatgpt':
      return nick.pinReason && nick.pinReason.includes('Đang active') ? 'Pool active' : 'Pool agy-byom';
    case 'byom-api':
      return 'Route riêng';
    case 'ag-adc':
      return 'ADC · GCP riêng';
    case 'ag-default':
      return 'Phiên AG chính';
    case 'ag-windows-user':
      return 'Chung keyring';
    default:
      return nick.authMode || 'Mặc định';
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

function basename(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;
}

function fmtReset(iso) {
  if (!iso) return 'không có giờ reset';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const mins = Math.round((d - Date.now()) / 60000);
  const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  if (mins <= 0) return `reset ${hm}`;
  const left = mins >= 60 ? `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}` : `${mins}p`;
  return `reset ${hm} (còn ${left})`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
}

function toast(t) {
  const el = $('#toast');
  el.textContent = t;
  el.hidden = false;
  clearTimeout(S.timers.toast);
  S.timers.toast = setTimeout(() => (el.hidden = true), 2800);
}

function quotaBar(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) {
    const bar = h('span', { class: 'bar unknown', title: 'Lượt theo gói / chưa rõ %' }, h('i'));
    bar.firstChild.style.width = '100%';
    return bar;
  }
  const n = Number(pct);
  const bar = h('span', { class: `bar ${n < 25 ? 'low' : ''}` }, h('i'));
  bar.firstChild.style.width = `${Math.min(100, Math.max(2, n))}%`;
  return bar;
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

function buildFallbackNicks() {
  const nicks = [];
  const agModels = S.models.filter((m) => !m.id.startsWith('byom/'));
  const agAvail = S.available.filter((m) => !m.id.startsWith('byom/'));
  const sfAg = S.status && S.status.surfaces && S.status.surfaces.antigravity;
  const agLogged = Boolean(
    (S.status && S.status.agy && S.status.agy.nick1Logged) ||
    (sfAg && (sfAg.ide || sfAg.agent || sfAg.cli)) ||
    agAvail.length > 0
  );
  nicks.push({
    id: 'ag-default',
    label: 'Antigravity Chính',
    provider: 'antigravity',
    authMode: 'ag-default',
    builtIn: true,
    loggedIn: agLogged,
    canPin: agLogged,
    pinReason: agLogged ? 'Phiên Antigravity mặc định' : 'Chưa đăng nhập Antigravity',
    models: agModels,
    availableModels: agLogged ? agAvail : [],
  });

  const by = S.status && S.status.byomAccounts;
  const gptAccounts = by && by.ok && Array.isArray(by.accounts) ? by.accounts : [];
  const gptModels = S.models.filter((m) => m.id.startsWith('byom/') && m.provider === 'gpt');
  const gptAvail = S.available.filter((m) => m.id.startsWith('byom/') && m.provider === 'gpt');
  gptAccounts.forEach((acc) => {
    const ok = acc.status === 'connected';
    nicks.push({
      id: `gpt-${acc.id}`,
      label: `${acc.name || acc.email || acc.id} (${acc.planType || 'GPT'})`,
      provider: 'chatgpt',
      authMode: 'byom-chatgpt',
      builtIn: true,
      byomAccountId: acc.id,
      email: acc.email || '',
      loggedIn: ok,
      canPin: ok,
      pinReason: acc.active ? 'Đang active trong pool agy-byom' : 'Tự chuyển active qua agy-byom chatgpt use khi giao việc',
      models: gptModels,
      availableModels: ok ? gptAvail : [],
    });
  });

  const otherByomModels = S.models.filter((m) => m.id.startsWith('byom/') && m.provider !== 'gpt');
  const otherByomAvail = S.available.filter((m) => m.id.startsWith('byom/') && m.provider !== 'gpt');
  if (otherByomModels.length) {
    nicks.push({
      id: 'byom-api-fallback',
      label: 'BYOM API Key',
      provider: 'claude',
      authMode: 'byom-api',
      builtIn: true,
      loggedIn: true,
      canPin: true,
      pinReason: 'Ghim qua route model riêng trên agy-byom',
      models: otherByomModels,
      availableModels: otherByomAvail,
    });
  }
  return nicks;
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
      availableModels = n.loggedIn && n.canPin
        ? models.filter((m) => (m.quotaPercent == null || m.quotaPercent > 0) && (m.weeklyPercent == null || m.weeklyPercent > 0))
        : [];
    }
    return { ...n, models, availableModels };
  });
  S.availableNickModels = S.nicks.filter((n) => n.loggedIn && n.canPin);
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
      // fallback to synthesized catalog below
    }
  }
  const fallback = buildFallbackNicks();
  applyNickCatalog({ nicks: fallback, availableNickModels: fallback.filter((n) => n.loggedIn && n.canPin) });
}

/* ---------- views ---------- */
function view(name) {
  S.view = name;
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (name === 'accounts') renderAccounts();
  if (name !== 'board') closeDrawer();
  if (name === 'office') enterOffice();
  else api.officeHide();
}

/* ---------- office (Agent Office embedded) ---------- */
async function enterOffice() {
  const st = await api.officeStatus();
  S.office = st;
  $('#office-floor').textContent = `floor: ${st.floor}`;
  $('#office-floor').title = st.floor;
  const state = $('#office-state');
  state.textContent = !st.installed ? 'chưa cài' : st.running ? `đang chạy · ${st.version}` : `đang tắt · ${st.version}`;
  state.classList.toggle('ok', st.running);
  $('#office-toggle').textContent = st.running ? (st.startedByApp ? 'Tắt văn phòng' : 'Đang chạy ngoài app') : 'Bật văn phòng';
  $('#office-toggle').disabled = !st.installed || (st.running && !st.startedByApp);
  ['#office-reload', '#office-ext'].forEach((s) => ($(s).disabled = !st.running));
  $('#office-pw').disabled = !st.hasPassword;
  $('#office-log').textContent = st.log.join('\n');
  $('#office-empty').hidden = st.running;
  if (st.running && S.view === 'office') placeOffice();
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
      btn.textContent = 'Đang bật…';
      await api.officeStart();
      toast('Văn phòng đã bật');
    }
  } catch (e) {
    toast(e.message);
  }
  await enterOffice();
}

/* ---------- board ---------- */
function renderBoard() {
  document.querySelectorAll('.col').forEach((col) => {
    const st = col.dataset.status;
    const items = S.tasks.filter((t) => t.status === st);
    col.querySelector('.count').textContent = items.length;
    const body = col.querySelector('.col-body');
    body.replaceChildren(
      ...(items.length
        ? items.map(taskCard)
        : [h('div', { class: 'empty-col' }, st === 'todo' ? 'Bấm "+ Việc mới" để tạo việc' : 'Trống')])
    );
  });
}

function agentChipInfo(a) {
  const explicitNick = findNick(a.nickId);
  const soleId = !a.nickId ? unambiguousNickForModel(a.model) : '';
  const nick = explicitNick || (soleId ? findNick(soleId) : null);
  let nickPart = '';
  if (a.nickId) {
    const validPin = Boolean(explicitNick && explicitNick.loggedIn && explicitNick.canPin);
    nickPart = `${validPin ? '' : '⚠ '}${shortNickLabel(explicitNick || a.nickId)}`;
  } else if (nick) {
    nickPart = shortNickLabel(nick);
  }
  const modelPart = displayName(a.model, nick) || '?';
  const colorKey = a.model ? providerOf(a.model) : nickColorKey(nick);
  return {
    colorKey,
    text: nickPart ? `${nickPart} · ${modelPart}` : modelPart,
    title: `@${a.name || 'agent'}${nick ? ` · ${nick.label}` : a.nickId ? ` · ${a.nickId}` : ''} · ${modelPart}`,
  };
}

function taskCard(t) {
  return h(
    'div',
    {
      class: `card ${S.current && S.current.id === t.id ? 'selected' : ''}`,
      onclick: () => {
        if (S.current && S.current.id === t.id) return;
        if (!confirmDiscardIfDirty()) return;
        openDrawer(t.id);
      },
    },
    h('div', { class: 'card-title' }, t.title || '(chưa đặt tên)'),
    h('div', { class: 'card-project mono' }, basename(t.project) || 'chưa chọn project'),
    h(
      'div',
      { class: 'chips' },
      t.agents.map((a) => {
        const ci = agentChipInfo(a);
        return h('span', { class: `chip p-${ci.colorKey}`, title: ci.title }, ci.text);
      })
    ),
    h('div', { class: 'card-foot' }, h('span', {}, `${t.agents.length} agent`), h('span', {}, fmtTime(t.updatedAt)))
  );
}

/* ---------- drawer ---------- */
function setDirty(flag) {
  const next = Boolean(flag);
  if (next) S.editRev += 1;
  S.dirty = next;
  const pill = $('#d-dirty');
  if (pill) pill.hidden = !S.dirty;
}

function confirmDiscardIfDirty() {
  if (!S.current || !S.dirty) return true;
  return window.confirm('Việc này có thay đổi chưa lưu. Đóng và bỏ thay đổi?');
}

function resetDeleteConfirm() {
  S.confirmDeleteId = null;
  clearTimeout(S.timers.deleteConfirm);
  const btn = $('#d-delete');
  if (btn) {
    btn.textContent = 'Xoá';
    btn.classList.remove('confirming');
  }
}

function blankTask() {
  return {
    id: null,
    title: '',
    project: '',
    goal: '',
    agents: [{ name: '', nickId: defaultFirstNickId(), model: '', mission: '' }],
    codexReview: true,
    status: 'todo',
    conversationId: null,
  };
}

function ensureAgentNickDefaults(task) {
  if (!task || !Array.isArray(task.agents)) return;
  const isSavedTask = Boolean(task.id);
  task.agents.forEach((a) => {
    if (a.nickId) return;
    if (isSavedTask) {
      a.nickId = unambiguousNickForModel(a.model) || '';
    } else if (!a.model) {
      a.nickId = defaultFirstNickId();
    } else {
      a.nickId = unambiguousNickForModel(a.model) || '';
    }
  });
}

function applySavedToCurrent(saved) {
  if (!S.current || !saved) return;
  S.current.id = saved.id;
  S.current.title = saved.title || '';
  S.current.project = saved.project || '';
  S.current.goal = saved.goal || '';
  S.current.codexReview = saved.codexReview !== false;
  S.current.status = saved.status || 'todo';
  S.current.conversationId = saved.conversationId || null;
  S.current.createdAt = saved.createdAt || S.current.createdAt;
  S.current.updatedAt = saved.updatedAt || S.current.updatedAt;
  const nextAgents = Array.isArray(saved.agents) ? saved.agents : [];
  if (Array.isArray(S.current.agents) && S.current.agents.length === nextAgents.length) {
    nextAgents.forEach((sa, idx) => {
      const target = S.current.agents[idx];
      target.name = sa.name || '';
      target.nickId = sa.nickId || '';
      target.model = sa.model || '';
      target.mission = sa.mission || '';
    });
  } else {
    S.current.agents = nextAgents.map((sa) => ({
      name: sa.name || '',
      nickId: sa.nickId || '',
      model: sa.model || '',
      mission: sa.mission || '',
    }));
  }
  ensureAgentNickDefaults(S.current);
}

function availSummaryText() {
  const pinnable = pinnableNicks();
  if (S.nicks.length) {
    let pairs = 0;
    pinnable.forEach((n) => {
      pairs += nickAvailableModels(n).length;
    });
    return `${pinnable.length} nick ghim được · ${pairs} model còn lượt`;
  }
  return `${S.available.length} model còn lượt`;
}

function openDrawer(id) {
  S.drawerToken += 1;
  const found = id ? S.tasks.find((x) => x.id === id) : null;
  const base = found || blankTask();
  S.current = JSON.parse(JSON.stringify(base));
  ensureAgentNickDefaults(S.current);
  S.lastSeq = 0;
  resetDeleteConfirm();
  setDirty(false);
  $('#drawer').hidden = false;
  fillDrawer();
  renderBoard();
  if (!id) $('#d-title').focus();
}

function closeDrawer() {
  S.drawerToken += 1;
  $('#drawer').hidden = true;
  S.current = null;
  setDirty(false);
  resetDeleteConfirm();
  clearTimeout(S.timers.chat);
  renderBoard();
}

function fillDrawer() {
  const t = S.current;
  if (!t) return;
  $('#d-title').value = t.title;
  $('#d-project').value = t.project;
  $('#d-goal').value = t.goal;
  $('#d-codex').checked = t.codexReview;
  $('#d-errors').replaceChildren();
  $('#d-avail').textContent = availSummaryText();
  renderAgents();
  $('#d-status').textContent = t.status === 'done' ? 'Mở lại' : 'Đánh dấu xong';
  $('#d-status').hidden = !t.id || t.status === 'todo';
  $('#d-delete').hidden = !t.id;
  $('#d-delete').disabled = Boolean(S.dispatching);
  resetDeleteConfirm();
  $('#d-dispatch').textContent = S.ag.connected ? 'Giao việc' : 'Giao việc (copy)';
  $('#d-dispatch').title = S.ag.connected ? 'Mở chat Antigravity mới với prompt này' : 'Copy prompt và chuyển sang Đang chạy; dán vào chat Antigravity';
  setupChat();
}

function syncDrawerScalars() {
  const t = S.current;
  if (!t) return;
  t.title = $('#d-title').value.trim();
  t.project = $('#d-project').value.trim();
  t.goal = $('#d-goal').value.trim();
  t.codexReview = $('#d-codex').checked;
}

function snapshotTaskFromDrawer() {
  if (!S.current) return null;
  syncDrawerScalars();
  const t = S.current;
  return {
    id: t.id || null,
    title: t.title,
    project: t.project,
    goal: t.goal,
    codexReview: Boolean(t.codexReview),
    status: t.status || 'todo',
    conversationId: t.conversationId || null,
    createdAt: t.createdAt || undefined,
    updatedAt: t.updatedAt || undefined,
    agents: (Array.isArray(t.agents) ? t.agents : []).map((a) => ({
      name: String(a.name || '').trim(),
      nickId: a.nickId ? String(a.nickId).trim() : null,
      model: String(a.model || '').trim(),
      mission: String(a.mission || '').trim(),
    })),
  };
}

function nickSelect(agent, onPick) {
  const pinnable = pinnableNicks();
  const sel = h('select', { class: 'nick-select', title: 'Chọn Nick thực thi cho agent này', onchange: (e) => onPick(e.target.value) });
  if (!pinnable.length) {
    sel.append(h('option', { value: '' }, '— chưa có nick ghim được —'));
  } else {
    const placeholder = !agent.nickId && agent.model ? '— chọn nick cho model này —' : '— chọn nick —';
    sel.append(h('option', { value: '' }, placeholder));
    pinnable.forEach((n) => {
      const cnt = nickAvailableModels(n).length;
      sel.append(
        h(
          'option',
          { value: n.id },
          `${n.label} · [${nickProviderLabel(n.provider)}]${cnt ? ` (${cnt})` : ' (hết lượt)'}`
        )
      );
    });
  }
  if (agent.nickId && !pinnable.some((n) => n.id === agent.nickId)) {
    const stale = findNick(agent.nickId);
    const suffix = stale && stale.label && stale.label !== agent.nickId ? ` (${stale.label})` : '';
    sel.append(h('option', { value: agent.nickId }, `⚠ Mất ghim nick (${agent.nickId}) — cần chọn lại${suffix}`));
  }
  sel.value = agent.nickId || '';
  return sel;
}

function modelSelect(agent, nick, onPick) {
  const sel = h('select', { class: 'model-select', title: 'Chọn Model còn lượt trên nick này', onchange: (e) => onPick(e.target.value) });
  const sourceAvail = S.nicks.length ? (nick ? nickAvailableModels(nick) : []) : S.available;
  const emptyText = S.nicks.length && !nick
    ? '— chọn nick trước —'
    : sourceAvail.length
    ? '— chọn model còn lượt —'
    : '— nick này chưa có model còn lượt —';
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
          `${m.displayName || m.id}${m.quotaRemaining ? ` · ${m.quotaRemaining}` : ''}${m.quotaPercent !== null && m.quotaPercent !== undefined && m.quotaPercent < 25 ? ' ⚠' : ''}`
        )
      )
    );
    sel.append(og);
  }

  if (agent.model && !sourceAvail.some((m) => m.id === agent.model)) {
    const warnDetail = S.nicks.length && !nick ? 'chọn nick ở trên để kiểm tra lượt' : 'hết lượt / chưa khả dụng trên nick này';
    sel.append(h('option', { value: agent.model }, `⚠ ${displayName(agent.model, nick)} · ${warnDetail}`));
  }
  sel.value = agent.model || '';
  return sel;
}

function renderAgents() {
  const wrap = $('#d-agents');
  if (!S.current) {
    wrap.replaceChildren();
    return;
  }
  const poolAccountIds = new Set();
  wrap.replaceChildren(
    ...S.current.agents.map((a, i) => {
      const nick = findNick(a.nickId);
      const p = a.model ? providerOf(a.model) : nickColorKey(nick);
      const m = findNickModel(nick, a.model) || (!nick ? modelInfo(a.model) : null);
      const autoProvider = providerOf(a.model);
      const name = a.name || `${autoProvider}-${i + 1}`;

      let poolConflict = false;
      if (nick && nick.authMode === 'byom-chatgpt') {
        const key = nick.byomAccountId || nick.id;
        if (poolAccountIds.size > 0 && !poolAccountIds.has(key)) poolConflict = true;
        poolAccountIds.add(key);
      }

      const row = h(
        'div',
        { class: `agent p-${p}` },
        h(
          'div',
          { class: 'agent-top' },
          h('span', { class: 'agent-name', title: 'Tên agent trên swarm' }, `@${name}`),
          nickSelect(a, (v) => {
            a.nickId = v;
            const nextNick = findNick(v);
            const nextAvail = nickAvailableModels(nextNick);
            if (a.model && !nextAvail.some((x) => x.id === a.model)) {
              a.model = '';
              if (!a.name || /^(gpt|gemini|claude|other)-\d+$/.test(a.name)) a.name = '';
            }
            setDirty(true);
            renderAgents();
          }),
          h(
            'button',
            {
              type: 'button',
              class: 'icon-btn',
              title: 'Bỏ agent',
              onclick: () => {
                S.current.agents.splice(i, 1);
                setDirty(true);
                renderAgents();
              },
            },
            '×'
          )
        ),
        modelSelect(a, nick, (v) => {
          a.model = v;
          if (!a.name || /^(gpt|gemini|claude|other)-\d+$/.test(a.name)) a.name = '';
          setDirty(true);
          renderAgents();
        }),
        a.model && m
          ? h(
              'div',
              { class: 'quota' },
              quotaBar(m.quotaPercent),
              h(
                'span',
                {},
                m.quotaRemaining
                  ? `5h còn ${m.quotaRemaining}`
                  : (m.provider || providerOf(m.id)) === 'gpt'
                  ? '5h theo gói GPT/Codex'
                  : 'không rõ lượt'
              ),
              m.quotaRemaining || m.quotaResets ? h('span', {}, fmtReset(m.quotaResets)) : null,
              m.weeklyRemaining ? h('span', {}, `tuần ${m.weeklyRemaining}`) : null,
              nick
                ? h(
                    'span',
                    { class: `pin-tag ${nick.loggedIn && nick.canPin ? 'ok' : 'warn'}`, title: nick.pinReason || '' },
                    pinModeShort(nick)
                  )
                : null
            )
          : nick
          ? h(
              'div',
              { class: 'quota' },
              h(
                'span',
                { class: nick.loggedIn && nick.canPin ? '' : 'warn-text' },
                nick.loggedIn && nick.canPin
                  ? `${nickAvailableModels(nick).length} model sẵn sàng trên ${nick.label}`
                  : `⚠ ${nick.pinReason || 'Nick này chưa đăng nhập hoặc không ghim độc lập được'}`
              ),
              h(
                'span',
                { class: `pin-tag ${nick.loggedIn && nick.canPin ? 'ok' : 'warn'}`, title: nick.pinReason || '' },
                pinModeShort(nick)
              )
            )
          : null,
        poolConflict
          ? h(
              'div',
              { class: 'small warn-text' },
              '⚠ Pool agy-byom chỉ active 1 nick GPT mỗi lượt; hãy tạo nick Codex độc lập (codex-home) ở tab Tài khoản để chạy song song nhiều nick GPT.'
            )
          : null,
        h('input', {
          placeholder: 'Nhiệm vụ của agent này',
          value: a.mission,
          oninput: (e) => {
            a.mission = e.target.value;
            setDirty(true);
          },
        })
      );
      return row;
    })
  );
}

function renderErrors(errors) {
  const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
  $('#d-errors').replaceChildren(...(list.length ? [h('div', { class: 'msg' }, h('ul', {}, list.map((e) => h('li', {}, e))))] : []));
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
  return v.ok;
}

async function saveDraft() {
  if (S.saving || S.dispatching || !S.current) return;
  const reqToken = S.drawerToken;
  const origIdRef = { id: S.current.id };
  const snapRev = S.editRev;
  const snap = snapshotTaskFromDrawer();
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
    toast('Đã lưu việc');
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
  const snap = snapshotTaskFromDrawer();
  if (!snap) return;

  S.saving = true;
  const btn = $('#d-copy');
  btn.disabled = true;
  try {
    if (!(await validateSnapshot(snap, reqToken, origIdRef))) return;
    const saved = await saveSnapshot(snap, reqToken, origIdRef, snapRev);
    if (S.current && S.drawerToken === reqToken && S.current.id === origIdRef.id) {
      if (S.editRev === snapRev) fillDrawer();
      else $('#d-delete').hidden = !S.current.id;
    }
    const promptText = await api.taskPrompt(saved);
    await api.copy(promptText);
    toast('Đã copy prompt. Dán vào chat Antigravity.');
  } catch (e) {
    toast(e.message || 'Không copy được prompt');
  } finally {
    S.saving = false;
    btn.disabled = false;
  }
}

async function dispatch() {
  if (S.dispatching || S.saving || !S.current) return;
  const reqToken = S.drawerToken;
  const origIdRef = { id: S.current.id };
  const wasNewTask = !S.current.id;
  const snapRev = S.editRev;
  const snap = snapshotTaskFromDrawer();
  if (!snap) return;
  const isStillCurrent = () => Boolean(S.current) && S.drawerToken === reqToken && S.current.id === origIdRef.id;

  S.dispatching = true;
  resetDeleteConfirm();
  const btn = $('#d-dispatch');
  const delBtn = $('#d-delete');
  btn.disabled = true;
  delBtn.disabled = true;
  try {
    if (!(await validateSnapshot(snap, reqToken, origIdRef))) return;
    const saved = await saveSnapshot(snap, reqToken, origIdRef, snapRev);
    const prep =
      typeof api.prepareDispatch === 'function'
        ? await api.prepareDispatch(saved)
        : { prompt: await api.taskPrompt(saved) };
    const text = prep && typeof prep.prompt === 'string' ? prep.prompt : String(prep || '');

    const runningTask = JSON.parse(JSON.stringify(saved));
    if (S.ag.connected) {
      try {
        const r = await api.agCreate({ title: `Việc: ${runningTask.title}`, model: 'gemini-4-hydrogen-high', prompt: text });
        runningTask.conversationId = r.id;
        toast('Đã mở chat mới trong Antigravity');
      } catch (e) {
        await api.copy(text);
        toast(`Không mở được chat (${e.message}). Đã copy prompt.`);
      }
    } else {
      await api.copy(text);
      toast('Đã copy prompt. Dán vào chat Antigravity; gắn phiên swarm ở dưới khi nó chạy.');
    }
    if (!wasNewTask && !S.tasks.some((x) => x.id === runningTask.id)) return;
    runningTask.status = 'running';
    const updated = await api.saveTask(runningTask);
    await loadTasks();
    if (isStillCurrent()) {
      if (S.editRev === snapRev) {
        applySavedToCurrent(updated);
        setDirty(false);
        fillDrawer();
      } else {
        S.current.status = updated.status;
        S.current.conversationId = updated.conversationId;
        $('#d-status').textContent = S.current.status === 'done' ? 'Mở lại' : 'Đánh dấu xong';
        $('#d-status').hidden = !S.current.id || S.current.status === 'todo';
        $('#d-delete').hidden = !S.current.id;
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
      else {
        S.current.status = snap.status;
        $('#d-status').textContent = S.current.status === 'done' ? 'Mở lại' : 'Đánh dấu xong';
      }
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
    btn.textContent = 'Chắc chắn xoá?';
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
    toast('Đã xoá việc');
  } catch (e) {
    toast(e.message || 'Không xoá được việc');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- chat in drawer ---------- */
async function setupChat() {
  clearTimeout(S.timers.chat);
  S.chatPollToken += 1;
  S.lastSeq = 0;
  const reqToken = S.chatPollToken;
  const t = S.current;
  if (!t) return;
  const reqTaskId = t.id;
  const reqConvId = t.conversationId;
  const linked = Boolean(reqConvId);
  $('#d-chat-wrap').hidden = !linked;
  $('#d-link-wrap').hidden = linked || t.status === 'todo';
  $('#d-chat').replaceChildren();
  $('#d-run').textContent = '';
  if (!linked && t.status !== 'todo') {
    try {
      const sessions = await api.swarmSessions();
      if (S.chatPollToken !== reqToken || !S.current || S.current.id !== reqTaskId || S.current.conversationId !== reqConvId) return;
      $('#d-link').replaceChildren(
        h('option', { value: '' }, sessions.length ? '— chọn phiên —' : 'Chưa có phiên swarm'),
        ...sessions.map((s) => h('option', { value: s.convId }, `${s.title} · ${s.memberCount} agent · ${fmtTime(s.updatedAt)}`))
      );
    } catch {
      if (S.chatPollToken !== reqToken || !S.current || S.current.id !== reqTaskId || S.current.conversationId !== reqConvId) return;
      $('#d-link').replaceChildren(h('option', { value: '' }, 'Không đọc được phiên swarm'));
    }
  }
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
    if (S.lastSeq === 0 && !msgs.length) {
      box.replaceChildren(h('div', { class: 'muted small' }, 'Chưa có tin nhắn swarm. Coordinator sẽ đăng khi giao việc cho agent.'));
    }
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
    }
    if (S.ag.connected) {
      try {
        const r = await api.agRunState(reqConvId);
        if (stale()) return;
        $('#d-run').textContent = r.runState === 'RUN_STATE_RUNNING' ? 'coordinator đang chạy' : 'coordinator đang chờ';
      } catch {
        if (stale()) return;
        $('#d-run').textContent = '';
      }
    }
  } catch {
    if (stale()) return;
  }
  if (stale()) return;
  S.timers.chat = setTimeout(pollChat, 2500);
}

function richText(text) {
  const frag = document.createDocumentFragment();
  String(text ?? '').split(/(@[a-z0-9][a-z0-9_-]*)/g).forEach((tok) => {
    if (!tok) return;
    frag.append(tok.startsWith('@') ? h('span', { class: 'mention' }, tok) : document.createTextNode(tok));
  });
  return frag;
}

/* ---------- multi-nick hub in accounts ---------- */
function syncNickPresetSelect() {
  const sel = $('#nf-api-preset');
  if (!sel) return;
  const presets = Array.isArray(S.presets) && S.presets.length ? S.presets : DEFAULT_PRESETS;
  const prev = sel.value || 'gemini';
  sel.replaceChildren(...presets.map((p) => h('option', { value: p }, p)));
  sel.value = presets.includes(prev) ? prev : presets[0];
}

function setNickFormMode(mode) {
  const m = Object.prototype.hasOwnProperty.call(NICK_MODE_DESC, mode) ? mode : 'codex-home';
  S.nickMode = m;
  document.querySelectorAll('.nick-mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.nickMode === m));
  const desc = $('#nf-desc');
  if (desc) desc.textContent = NICK_MODE_DESC[m];
  $('#nf-fields-codex').hidden = m !== 'codex-home';
  $('#nf-fields-api').hidden = m !== 'byom-api';
  $('#nf-fields-adc').hidden = m !== 'ag-adc';
  $('#nf-fields-pool').hidden = m !== 'byom-chatgpt';
}

function nickQuotaSummary(n) {
  const avail = nickAvailableModels(n);
  const total = (n.models || []).length;
  const countText = `${avail.length}/${total} model khả dụng`;
  const withPct = avail.filter((m) => m.quotaPercent != null && Number.isFinite(Number(m.quotaPercent)));
  if (withPct.length) {
    const sample = withPct.reduce((min, cur) => (Number(cur.quotaPercent) < Number(min.quotaPercent) ? cur : min), withPct[0]);
    return h(
      'div',
      { class: 'nick-quota' },
      h('span', {}, countText),
      quotaBar(sample.quotaPercent),
      h('span', {}, sample.quotaRemaining ? `5h còn ${sample.quotaRemaining}` : `${sample.quotaPercent}%`),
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
  return h('div', { class: 'nick-quota' }, h('span', {}, total ? `0/${total} model còn lượt` : 'Chưa có model khả dụng'));
}

async function handleLoginNick(n, btn) {
  btn.disabled = true;
  try {
    let r;
    if (typeof api.loginNick === 'function') {
      r = await api.loginNick(n.id);
    } else if (n.authMode === 'byom-chatgpt') {
      r = n.byomAccountId ? await api.chatgptAction('use', n.byomAccountId) : await api.loginChatGPT();
    } else if (n.authMode === 'codex-home') {
      r = await api.loginCodex();
    } else if (n.authMode === 'ag-default') {
      r = await api.surfaceLogin('antigravity', 'cli', {});
    } else {
      r = { ok: false, hint: 'Loại nick này cấu hình qua API key.' };
    }
    toast((r && (r.hint || r.output)) || (r && r.ok !== false ? 'Đã mở đăng nhập / kích hoạt nick.' : 'Không kích hoạt được nick này.'));
    await refreshStatus();
    setTimeout(refreshStatus, 4000);
  } catch (e) {
    toast(e.message || 'Lỗi khi đăng nhập nick');
  } finally {
    btn.disabled = false;
  }
}

async function handleDeleteNick(n, btn) {
  if (S.confirmDeleteNickId !== n.id) {
    S.confirmDeleteNickId = n.id;
    btn.textContent = 'Chắc chắn xoá?';
    btn.classList.add('confirming');
    clearTimeout(S.timers.deleteNickConfirm);
    S.timers.deleteNickConfirm = setTimeout(() => {
      if (S.confirmDeleteNickId === n.id) {
        S.confirmDeleteNickId = null;
        if (btn.isConnected) {
          btn.textContent = 'Xoá';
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
    if (typeof api.deleteNick !== 'function') throw new Error('Backend chưa hỗ trợ xoá nick.');
    const cat = await api.deleteNick(n.id);
    applyNickCatalog(cat);
    renderNickHub();
    if (S.current) renderAgents();
    renderBoard();
    toast(`Đã xoá nick "${n.label}"`);
  } catch (e) {
    toast(e.message || 'Không xoá được nick');
  } finally {
    btn.disabled = false;
  }
}

function renderNickHub() {
  const summary = $('#nick-hub-summary');
  const listEl = $('#nick-list');
  if (!summary || !listEl) return;

  const pinnableCount = pinnableNicks().length;
  summary.replaceChildren(
    badge(`${pinnableCount} nick ghim được`, pinnableCount ? 'ok' : 'warn'),
    badge(`${S.nicks.length} hồ sơ`, '')
  );

  if (!S.nicks.length) {
    listEl.replaceChildren(h('div', { class: 'muted small' }, 'Chưa có hồ sơ nick nào. Hãy thêm nick mới ở khung bên cạnh.'));
    return;
  }

  listEl.replaceChildren(
    ...S.nicks.map((n) => {
      const loginBtnLabel = n.authMode === 'byom-chatgpt' && n.loggedIn ? 'Kích hoạt / Đăng nhập' : 'Đăng nhập / Kích hoạt';
      const loginBtn = h('button', { type: 'button', class: 'btn small' }, loginBtnLabel);
      loginBtn.addEventListener('click', () => handleLoginNick(n, loginBtn));

      let delBtn = null;
      if (!n.builtIn) {
        const confirming = S.confirmDeleteNickId === n.id;
        delBtn = h(
          'button',
          { type: 'button', class: `btn ghost danger small ${confirming ? 'confirming' : ''}` },
          confirming ? 'Chắc chắn xoá?' : 'Xoá'
        );
        delBtn.addEventListener('click', () => handleDeleteNick(n, delBtn));
      }

      return h(
        'div',
        { class: `nick-item p-${nickColorKey(n)}` },
        h(
          'div',
          { class: 'nick-item-top' },
          h(
            'div',
            { class: 'nick-item-title' },
            h('span', {}, n.label || n.id),
            n.builtIn ? badge('tự động', '') : null
          ),
          h(
            'div',
            { class: 'nick-badges' },
            badge(n.authMode || 'unknown', ''),
            badge(n.loggedIn ? 'Đã đăng nhập' : 'Chưa đăng nhập', n.loggedIn ? 'ok' : 'bad'),
            badge(n.canPin ? '✓ Ghim độc lập' : '⚠ Chưa ghim được', n.canPin ? 'ok' : 'warn')
          )
        ),
        h(
          'div',
          { class: 'nick-meta' },
          h(
            'span',
            { class: n.canPin ? 'muted small' : 'warn-text small' },
            `${n.pinReason || (n.canPin ? 'Cô lập độc lập' : 'Chưa thể ghim độc lập')}${n.gcpProject ? ` · GCP: ${n.gcpProject}` : ''}`
          )
        ),
        h(
          'div',
          { class: 'nick-meta' },
          nickQuotaSummary(n),
          h('div', { class: 'nick-actions' }, loginBtn, delBtn)
        )
      );
    })
  );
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
      toast('Nhập tên hiển thị cho nick Codex (VD: Nick GPT B).');
      labelInput.focus();
      return;
    }
    const btn = $('#nf-codex-btn');
    btn.disabled = true;
    try {
      if (typeof api.saveNick !== 'function') throw new Error('Backend Đa Nick chưa sẵn sàng trên nhánh này.');
      const id = makeNickId('codex', label);
      const cat = await api.saveNick({ id, label, provider: 'codex', authMode: 'codex-home' });
      applyNickCatalog(cat);
      labelInput.value = '';
      renderNickHub();
      if (typeof api.loginNick === 'function') {
        const lr = await api.loginNick(id);
        toast((lr && lr.hint) || 'Đã tạo nick Codex độc lập và mở cửa sổ đăng nhập.');
      } else {
        toast('Đã tạo nick Codex độc lập.');
      }
      await refreshStatus();
      setTimeout(refreshStatus, 4000);
    } catch (e) {
      toast(e.message || 'Không tạo được nick Codex');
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
      toast('Nhập tên hiển thị cho nick API Key.');
      labelInput.focus();
      return;
    }
    if (!defaultModel) {
      toast('Nhập Model mặc định (VD: gemini-2.5-pro hoặc claude-opus-5.5).');
      modelInput.focus();
      return;
    }
    if (!apiKey || apiKey.length < 8) {
      toast('Nhập API key hợp lệ (ít nhất 8 ký tự).');
      keyInput.focus();
      return;
    }

    // Wipe API key input immediately upon dispatch
    keyInput.value = '';
    const btn = $('#nf-api-btn');
    btn.disabled = true;
    try {
      const id = makeNickId('api', label);
      const provider = preset === 'anthropic' ? 'claude' : preset === 'openai' ? 'chatgpt' : 'antigravity';
      if (typeof api.saveNick === 'function') {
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
      } else {
        const r = await api.addProvider({ preset, model: defaultModel, apiKey });
        if (!r.ok) throw new Error(r.output || 'Không thêm được provider API');
      }
      labelInput.value = '';
      modelInput.value = '';
      toast('Đã thêm nick API Key riêng.');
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
      toast('Nhập tên hiển thị cho nick Google Cloud ADC.');
      labelInput.focus();
      return;
    }
    if (!gcpProject || !/^[a-z0-9][a-z0-9.:_-]{1,80}$/i.test(gcpProject)) {
      toast('Nhập GCP Project ID hợp lệ.');
      projInput.focus();
      return;
    }
    const btn = $('#nf-adc-btn');
    btn.disabled = true;
    try {
      if (typeof api.saveNick !== 'function') throw new Error('Backend Đa Nick chưa sẵn sàng trên nhánh này.');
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
      renderNickHub();
      if (typeof api.loginNick === 'function') {
        const lr = await api.loginNick(id);
        toast((lr && lr.hint) || 'Đã tạo nick ADC và mở cửa sổ gcloud đăng nhập.');
      } else {
        toast('Đã tạo nick ADC.');
      }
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
      toast('Đã mở cửa sổ đăng nhập ChatGPT vào pool agy-byom. Xong bấm Cập nhật lượt dùng.');
      setTimeout(refreshStatus, 5000);
    } catch (e) {
      toast(e.message || 'Không mở được đăng nhập ChatGPT');
    } finally {
      btn.disabled = false;
    }
  });
}

/* ---------- accounts ---------- */
function acctCard(provider, title, badgeEl, ...body) {
  return h('div', { class: `acct p-${provider}` }, h('div', { class: 'acct-title' }, h('b', {}, title), badgeEl), ...body);
}
function badge(text, kind) {
  return h('span', { class: `badge ${kind || ''}` }, text);
}
function quotaLines(list) {
  if (!list.length) return h('div', { class: 'muted small' }, 'Không có model nào trong snapshot.');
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
        h('span', { class: 'grow', title: g.names.join(', ') }, `${g.names.length} model · 5 giờ`),
        quotaBar(g.quotaPercent),
        h('span', {}, g.quotaRemaining || '?'),
        h('span', { class: 'muted small' }, g.quotaRemaining ? fmtReset(g.quotaResets) : 'không có giờ reset')
      ),
      g.weeklyRemaining
        ? h('div', { class: 'line' }, h('span', { class: 'grow muted' }, 'tuần'), quotaBar(g.weeklyPercent), h('span', {}, g.weeklyRemaining), h('span', { class: 'muted small' }, fmtReset(g.weeklyResets)))
        : null,
    ])
  );
}

const SURFACES = [
  ['ide', 'IDE'],
  ['agent', 'Agent'],
  ['cli', 'CLI'],
];

/** IDE / Agent / CLI buttons: green "Đã đăng nhập" when signed in, otherwise a sign-in action. */
function surfaceRow(provider, state, info = {}) {
  const s = state || {};
  return h(
    'div',
    { class: 'surfaces' },
    SURFACES.map(([key, label]) => {
      const done = Boolean(s[key]);
      const btn = h(
        'button',
        { class: `surface ${done ? 'done' : ''}`, title: done ? `${label}: đã đăng nhập (bấm để đăng nhập lại)` : `Đăng nhập ${label}` },
        h('span', { class: 'surface-label' }, label),
        h('span', { class: 'surface-state' }, done ? '✓ Đã đăng nhập' : 'Đăng nhập')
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
  $('#models-time').textContent = S.capturedAt ? `Lượt dùng cập nhật lúc ${fmtTime(S.capturedAt)}` : 'Chưa có dữ liệu lượt dùng';
  const presets = await ensurePresets();
  renderNickHub();

  const st = S.status;
  const grid = $('#acct-grid');
  if (!st) {
    grid.replaceChildren(h('div', { class: 'muted' }, 'Đang kiểm tra…'));
    return;
  }
  const sf = st.surfaces || {};
  const by = st.byomAccounts || { ok: false, accounts: [], error: 'Chưa có dữ liệu' };
  const gptAccounts = by.ok ? by.accounts : [];
  const gptModels = S.models.filter((m) => m.provider === 'gpt');
  const gemModels = S.models.filter((m) => m.provider === 'gemini');
  const claudeAg = S.models.filter((m) => m.provider === 'claude' && !m.id.startsWith('byom/'));
  const claudeByom = S.models.filter((m) => m.provider === 'claude' && m.id.startsWith('byom/'));
  const allDone = (o) => o && o.ide && o.agent && o.cli;
  const anyDone = (o) => o && (o.ide || o.agent || o.cli);
  const headBadge = (o) => (allDone(o) ? badge('đủ 3 nơi', 'ok') : anyDone(o) ? badge('thiếu nơi', 'warn') : badge('chưa đăng nhập', 'bad'));

  const gptFamilies = [...new Set(gptModels.map((m) => m.displayName.replace(/\s*\([^)]+\)\s*$/, '').trim()))];
  const gpt = acctCard(
    'gpt',
    'ChatGPT',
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
              badge(a.active ? 'đang dùng' : a.status, a.status === 'connected' ? 'ok' : 'warn'),
              h('button', { class: 'btn ghost small', onclick: () => acctAction(a.status === 'connected' && a.active ? 'disable' : 'enable', a.id) }, a.active ? 'Tắt' : 'Bật')
            )
          )
        : h('div', { class: 'muted small' }, by.ok ? 'Chưa có nick nào.' : by.error)
    ),
    gptFamilies.length ? h('div', { class: 'model-pills' }, gptFamilies.map((f) => h('span', { class: 'model-pill' }, f))) : null,
    h('div', { class: `small ${gptModels.length ? 'muted' : 'warn-text'}` }, gptModels.length ? `${gptModels.length} model GPT khả dụng · lượt theo gói ChatGPT` : 'Chưa thấy model GPT. Bấm "Cập nhật lượt dùng"; nếu vẫn trống, bấm IDE/Agent/CLI để đồng bộ lại.'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary small', onclick: () => run(api.loginChatGPT, 'Đã mở cửa sổ đăng nhập ChatGPT. Làm xong thì bấm Cập nhật.') }, '+ Thêm nick GPT'))
  );

  const agCard = acctCard(
    'gemini',
    'Antigravity (Google)',
    headBadge(sf.antigravity),
    surfaceRow('antigravity', sf.antigravity),
    st.agy && st.agy.nick2UserExists
      ? h('div', { class: 'lines' }, h('div', { class: 'line' }, h('span', { class: 'grow' }, 'Nick 2 (user Windows riêng)'), badge(st.agy.nick2Logged ? 'đã đăng nhập CLI' : 'chưa đăng nhập', st.agy.nick2Logged ? 'ok' : 'warn')))
      : null,
    h('div', { class: 'small' }, 'Lượt Gemini'),
    quotaLines(gemModels)
  );

  const claudeCard = acctCard(
    'claude',
    'Claude',
    headBadge(sf.claude),
    surfaceRow('claude', sf.claude),
    h('div', { class: 'muted small' }, 'Claude chạy qua tài khoản Antigravity, dùng chung lượt "Claude and GPT".'),
    quotaLines(claudeAg),
    claudeByom.length ? [h('div', { class: 'small' }, 'Qua API key (BYOM)'), quotaLines(claudeByom)] : null,
    providerForm('anthropic', 'claude-opus-5.5', presets)
  );

  const cx = st.codex || {};
  const codexMcp = st.codexMcp || {};
  const codexCard = acctCard(
    'codex',
    'Codex',
    headBadge(sf.codex),
    surfaceRow('codex', sf.codex, { ideInstalled: Boolean(sf.codex && sf.codex.ideInstalled) }),
    h(
      'div',
      { class: 'lines' },
      h('div', { class: 'line' }, h('span', {}, 'Phiên bản CLI'), h('span', { class: 'muted' }, cx.version || '—')),
      h('div', { class: 'line' }, h('span', {}, 'Review qua MCP trong Antigravity'), badge(codexMcp.ok ? `${codexMcp.toolCount} tool` : 'chưa có', codexMcp.ok ? 'ok' : 'bad')),
      sf.codex && !sf.codex.ideInstalled ? h('div', { class: 'muted small' }, 'IDE: chưa cài extension Codex; bấm IDE để mở trang cài.') : null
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
        ? 'GitHub CLI đã đăng nhập: Văn phòng clone repo, hiện issue / PR và mở PR được.'
        : gh.gitCredential
        ? 'Git (IDE) đã có đăng nhập nhưng GitHub CLI thì chưa, nên Văn phòng chưa dùng được. Bấm CLI và làm hết các bước trong cửa sổ.'
        : 'Bấm CLI để đăng nhập GitHub CLI (Văn phòng cần nó).'
    )
  );

  const otherCard = acctCard('other', 'Nhà cung cấp khác', badge('API key'), h('div', { class: 'muted small' }, 'OpenRouter, DeepSeek, Groq, Qwen… thêm qua gateway agy-byom. Key chỉ đi thẳng vào agy-byom, app không lưu.'), providerForm(null, '', presets));

  grid.replaceChildren(agCard, gpt, claudeCard, codexCard, ghCard, otherCard);
}

function providerForm(fixedPreset, defaultModel, presets = []) {
  const presetSel = fixedPreset ? null : h('select', {}, presets.filter((p) => p !== 'anthropic').map((p) => h('option', { value: p }, p)));
  const model = h('input', { placeholder: 'Model ID', value: defaultModel, class: 'mono' });
  const key = h('input', { type: 'password', placeholder: 'API key', autocomplete: 'off' });
  const btn = h('button', { type: 'button', class: 'btn small' }, fixedPreset ? 'Thêm API key Anthropic' : 'Thêm');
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
      if (typeof api.saveNick === 'function') {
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
        toast(`Đã thêm hồ sơ nick API "${label}".`);
        await refreshStatus();
      } else {
        const r = await api.addProvider({ preset, model: modelVal, apiKey: rawKey });
        if (!r.ok) throw new Error(r.output || 'Không thêm được API key');
        toast('Đã thêm. Bấm "Cập nhật lượt dùng" để thấy model mới.');
        await refreshStatus();
      }
    } catch (e) {
      toast(e.message);
    } finally {
      key.value = '';
      btn.disabled = false;
    }
  });
  return h('div', { class: 'form' }, presetSel, h('div', { class: presetSel ? '' : 'full' }, model), h('div', { class: 'full' }, key), h('div', { class: 'full' }, btn));
}

async function run(fn, okMsg) {
  try {
    await fn();
    toast(okMsg);
  } catch (e) {
    toast(e.message);
  }
}

async function acctAction(action, id) {
  const r = await api.chatgptAction(action, id);
  toast(r.ok ? 'Đã cập nhật nick' : `Lỗi: ${r.output}`);
  await refreshStatus();
}

async function refreshModels() {
  const btn = $('#btn-refresh-models');
  btn.disabled = true;
  try {
    const r = await api.refreshModelsLive();
    toast(`Đã cập nhật lượt dùng (${r.count} model)`);
  } catch (e) {
    await api.copy(await api.refreshModelsPrompt());
    toast(`Không đọc trực tiếp được (${e.message}). Đã copy prompt để nhờ Antigravity.`);
  } finally {
    btn.disabled = false;
  }
  await refreshStatus();
}

/* ---------- theme picker ---------- */
const THEME_MODES = [
  ['midnight', 'Đêm xanh'],
  ['dark', 'Tối than'],
  ['forest', 'Rừng ngọc'],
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
      h('button', { class: `mode-btn mb-${k}`, 'data-mode': k, onclick: () => applyTheme(k, document.documentElement.dataset.accent) }, label)
    )
  );
  $('#theme-accents').replaceChildren(
    ...THEME_ACCENTS.map(([k, label]) =>
      h('button', { class: `swatch sw-${k}`, 'data-accent': k, title: label, onclick: () => applyTheme(document.documentElement.dataset.mode, k) })
    )
  );
  applyTheme(mode, accent);
  const pop = $('#theme-pop');
  const setPop = (open) => {
    pop.hidden = !open;
    if (S.view === 'office') {
      if (open) api.officeHide();
      else if (S.office && S.office.running) placeOffice();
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

/* ---------- data ---------- */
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
      }
    }
  } catch {
    // ignore transient status failures
  }
}

async function init() {
  document.querySelectorAll('.tab-btn').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.view !== S.view && S.view === 'board' && !confirmDiscardIfDirty()) return;
      view(b.dataset.view);
    })
  );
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
  $('#d-title').addEventListener('input', () => setDirty(true));
  $('#d-project').addEventListener('input', () => setDirty(true));
  $('#d-goal').addEventListener('input', () => setDirty(true));
  $('#d-codex').addEventListener('change', () => setDirty(true));
  $('#d-add-agent').addEventListener('click', () => {
    if (!S.current) return;
    S.current.agents.push({ name: '', nickId: defaultFirstNickId(), model: '', mission: '' });
    setDirty(true);
    renderAgents();
  });
  $('#d-pick').addEventListener('click', async () => {
    const p = await api.chooseProject($('#d-project').value);
    if (p && p !== $('#d-project').value) {
      $('#d-project').value = p;
      setDirty(true);
    }
  });
  $('#d-save').addEventListener('click', saveDraft);
  $('#d-copy').addEventListener('click', copyPrompt);
  $('#d-dispatch').addEventListener('click', dispatch);
  $('#d-status').addEventListener('click', toggleDone);
  $('#d-delete').addEventListener('click', deleteCurrent);
  $('#d-link').addEventListener('change', async (e) => {
    const chosen = e.target.value;
    if (!chosen || !S.current || S.saving || S.dispatching) return;
    const reqToken = S.drawerToken;
    const origIdRef = { id: S.current.id };
    const snapRev = S.editRev;
    const snap = snapshotTaskFromDrawer();
    if (!snap) return;
    snap.conversationId = chosen;
    S.saving = true;
    try {
      await saveSnapshot(snap, reqToken, origIdRef, snapRev);
      if (S.current && S.drawerToken === reqToken && S.current.id === origIdRef.id) {
        if (S.editRev === snapRev) fillDrawer();
        else {
          S.current.conversationId = chosen;
          setupChat();
        }
      }
    } catch (err) {
      toast(err.message);
    } finally {
      S.saving = false;
    }
  });
  $('#btn-refresh-models').addEventListener('click', refreshModels);
  $('#office-toggle').addEventListener('click', toggleOffice);
  $('#office-reload').addEventListener('click', () => api.officeReload());
  $('#office-ext').addEventListener('click', () => api.officeOpenExternal());
  $('#office-pw').addEventListener('click', async () => toast((await api.officeCopyPassword()) ? 'Đã copy mật khẩu văn phòng' : 'Chưa có mật khẩu'));
  $('#office-floor-btn').addEventListener('click', async () => {
    const f = await api.officeChooseFloor();
    if (f) {
      toast('Đã đổi floor. Tắt rồi bật lại văn phòng để áp dụng.');
      enterOffice();
    }
  });
  window.addEventListener('resize', () => {
    if (S.view === 'office' && S.office && S.office.running) placeOffice();
  });

  initThemePicker();
  initNickForm();
  ensurePresets();
  view('board');
  S.ag = await api.agInfo();
  $('#conn').textContent = S.ag.connected ? 'Antigravity đã kết nối' : 'Antigravity: chế độ copy';
  $('#conn').classList.toggle('ok', S.ag.connected);
  await loadTasks();
  await refreshStatus();
  try {
    await api.refreshModelsLive();
    await refreshStatus();
  } catch {
    // keep the last snapshot
  }
  setInterval(refreshStatus, 60000);
  setInterval(() => api.refreshModelsLive().then(refreshStatus).catch(() => {}), 120000);
}

window.__ui = {
  view,
  setTheme: applyTheme,
  openThemePicker: (open = true) => {
    $('#theme-pop').hidden = !open;
  },
  openFirstTask: () => {
    const t = S.tasks.find((x) => x.conversationId) || S.tasks[0];
    if (t) openDrawer(t.id);
  },
};

init();
