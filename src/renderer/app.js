'use strict';

/* global api */ // exposed by preload via contextBridge as window.api
const $ = (s) => document.querySelector(s);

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
  gpt: 'GPT',
  gemini: 'Gemini',
  other: 'Khác',
};
const DEFAULT_PRESETS = ['gemini', 'anthropic', 'openai', 'openrouter', 'deepseek', 'groq', 'together', 'fireworks', 'qwen', 'zai', 'kimi'];

function nickModeDesc(mode) {
  switch (mode) {
    case 'codex-home':
      return tx(
        'Tạo thêm nick Codex cô lập hoàn toàn qua CODEX_HOME riêng, chạy song song vô tư không đụng hàng.',
        'Tạo hồ sơ Codex độc lập cô lập qua CODEX_HOME riêng để chạy song song.'
      );
    case 'ag-profile':
      return tx(
        'Mở một cửa sổ Antigravity độc lập (--user-data-dir riêng) để login Google acc khác và xài song song.',
        'Tạo cửa sổ Antigravity độc lập với thư mục dữ liệu riêng để đăng nhập tài khoản Google phụ.'
      );
    case 'byom-api':
      return tx(
        'Gắn API Key riêng (Gemini, Claude, OpenAI, OpenRouter...) qua route độc lập trên agy-byom.',
        'Thêm nick dùng API Key riêng qua route độc lập trên gateway agy-byom.'
      );
    case 'ag-adc':
      return tx(
        'Cô lập xác thực Google Cloud ADC và quota theo GCP Project riêng (cần cài sẵn gcloud).',
        'Cô lập xác thực Google Cloud ADC theo GCP Project riêng.'
      );
    case 'byom-chatgpt':
      return tx(
        'Nạp thêm nick ChatGPT vào pool agy-byom để đảo nhanh nick active cho toàn hệ thống.',
        'Thêm tài khoản ChatGPT vào pool agy-byom.'
      );
    default:
      return '';
  }
}

/* ---------- DOM helper ---------- */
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

function bestNickForModel(modelId) {
  if (!modelId) return '';
  const pinnable = pinnableNicks();
  const availOwners = pinnable.filter((n) => nickAvailableModels(n).some((m) => m.id === modelId));
  if (availOwners.length === 1) return availOwners[0].id;
  if (availOwners.length > 1) {
    const preferred =
      availOwners.find((n) => n.id === 'ag-default') ||
      availOwners.find((n) => n.pinReason && n.pinReason.includes('active')) ||
      availOwners.find((n) => n.id === 'codex-default') ||
      availOwners[0];
    return preferred ? preferred.id : '';
  }
  const anyOwners = S.nicks.filter(
    (n) => n && ((n.models || []).some((m) => m.id === modelId) || (n.availableModels || []).some((m) => m.id === modelId))
  );
  if (anyOwners.length === 1 && anyOwners[0].loggedIn && anyOwners[0].canPin) return anyOwners[0].id;
  return '';
}

function defaultFirstNickId() {
  const pinnable = pinnableNicks();
  const withQuota = pinnable.find((n) => nickAvailableModels(n).length > 0);
  if (withQuota) return withQuota.id;
  return pinnable[0] ? pinnable[0].id : '';
}

function defaultModelForNick(nickId) {
  const nick = findNick(nickId);
  const avail = nickAvailableModels(nick);
  if (avail.length) return avail[0].id;
  return '';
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
    const bar = h('span', { class: 'bar unknown', title: tx('Mana tính theo gói thuê bao', 'Lượt theo gói / chưa rõ %') }, h('i'));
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
  setTxt('#btn-lang', 'Vibe: GenZ', 'Vibe: Chuẩn');
  setTxt('#tab-board', 'Việc', 'Việc');
  setTxt('#tab-office', 'Văn phòng', 'Văn phòng');
  setTxt('#tab-accounts', 'Tài khoản', 'Tài khoản');
  setTxt('#btn-theme', 'Đổi màu', 'Giao diện');
  setTxt('#lbl-theme-bg', 'Tông nền', 'Chế độ nền');
  setTxt('#lbl-theme-accent', 'Màu nhấn', 'Màu chủ đạo');
  setTxt('#btn-new', '+ Lên kèo mới', '+ Việc mới');

  setTxt(
    '#board-hint',
    'Các ô kèo chia đều tăm tắp. Bấm vô ô bất kỳ để phóng to xem full thông tin, chọn chat AG hoặc copy prompt.',
    'Các ô công việc có kích thước bằng nhau. Bấm vào từng ô để phóng to xem chi tiết và thao tác.'
  );
  setTxt('[data-col-title="todo"]', 'Hàng đợi', 'Chờ giao');
  setTxt('[data-col-title="running"]', 'Đang cày', 'Đang chạy');
  setTxt('[data-col-title="done"]', 'Đã chốt', 'Hoàn thành');

  setTxt('#office-floor-btn', 'Đổi floor', 'Đổi thư mục');
  setTxt('#office-reload', 'Load lại', 'Tải lại');
  setTxt('#office-pw', 'Copy pass', 'Copy mật khẩu');
  setTxt('#office-ext', 'Mở trình duyệt', 'Mở ngoài');
  setTxt('#office-empty-title', 'Văn phòng 3D đang nghỉ', 'Agent Office đang tắt');
  setTxt(
    '#office-empty-desc',
    'Bấm "Bật văn phòng" để lên đèn. Đã khóa lỗi chuột tự quay vòng và trượt camera trên khung 3D.',
    'Bấm "Bật văn phòng" để khởi chạy. Đã tích hợp bộ ổn định chuột chống quay và chống trượt.'
  );

  setTxt('#acct-main-title', 'Tài khoản & Chạy Song Song 2 Nick', 'Tài khoản & Đa Nick Song Song');
  setTxt(
    '#acct-main-sub',
    'Login một lúc 2 acc Antigravity (Gemini) hoặc 2 acc Codex để chia việc cày song song không đụng quota. Thực thi cuối vẫn chạy gọn trong chat Antigravity.',
    'Đăng nhập đồng thời 2 tài khoản Antigravity (Gemini) hoặc 2 tài khoản Codex để sử dụng song song.'
  );
  setTxt('#btn-refresh-models', 'Check lại mana', 'Cập nhật lượt dùng');
  setTxt('#dual-title', 'Khu 1 · Cặp Đôi Song Song (2 Acc Antigravity Gemini / 2 Acc Codex)', 'Khu 1 · Đăng Nhập & Chạy Song Song 2 Tài Khoản');
  setTxt(
    '#dual-sub',
    'Mỗi bên dựng sẵn 2 slot tách biệt. Bật đủ 2 slot là gán 2 agent chạy song song ngon lành.',
    'Mỗi nền tảng hỗ trợ 2 vị trí tài khoản độc lập để phân bổ cho các agent chạy cùng lúc.'
  );
  setTxt('#hub-title', 'Khu 2 · Tất Cả Hồ Sơ Nick & Thêm Nick Phụ', 'Khu 2 · Danh Sách Hồ Sơ Nick & Mở Rộng');
  setTxt('#surface-title', 'Khu 3 · Kết Nối Hệ Thống Chung (IDE · App · CLI & GitHub)', 'Khu 3 · Trạng Thái Đăng Nhập Bề Mặt Chung');

  setTxt('#lbl-sec-goal', '1. Mục tiêu chốt hạ', '1. Mục tiêu công việc');
  setTxt('#lbl-sec-conv', '2. Folder Conversations của Antigravity & Chọn Phiên Chat', '2. Thư mục Conversations AG & Chọn Chat');
  setTxt('#lbl-proj-path', 'Đường dẫn (trỏ thẳng tới folder conversations hiện tại của Antigravity)', 'Đường dẫn thư mục conversations của Antigravity');
  setTxt('#d-mode-new', 'Tạo chat mới trong AG', 'Tạo cuộc trò chuyện mới');
  setTxt('#d-mode-existing', 'Chọn chat hiện có trong AG', 'Chọn cuộc trò chuyện sẵn có');
  setTxt('#d-refresh-convs', 'Load lại list chat', 'Làm mới danh sách');
  setTxt('#lbl-sec-agents', '3. Đội hình Agent (Ghim Nick + Model chạy song song)', '3. Phân công Agent (Nick + Model)');
  setTxt('#lbl-codex-check', 'Ghép nhánh xong nhờ Codex soi lại code', 'Codex review sau khi ghép nhánh');
  setTxt('#lbl-sec-chat', '4. Tin nhắn trong phiên Chat / Swarm đã gắn', '4. Nội dung hội thoại / Swarm');
  setTxt('#d-save', 'Lưu nháp', 'Lưu');

  updateConnLabel();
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
    : tx('AG hệ copy-paste', 'Antigravity: chế độ copy');
  el.classList.toggle('ok', Boolean(S.ag.connected));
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
  btn.textContent =
    mode === 'fps'
      ? tx('Chuột: Khóa tâm FPS', 'Chuột: Khóa tâm (FPS)')
      : tx('Chuột: Kéo xoay mượt', 'Chuột: Kéo thả ổn định');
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
  $('#office-toggle').textContent = st.running
    ? st.startedByApp
      ? tx('Tắt văn phòng', 'Dừng văn phòng')
      : tx('Đang chạy ngoài', 'Chạy ngoài app')
    : tx('Bật văn phòng', 'Bật văn phòng');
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
      btn.textContent = tx('Đang lên đèn...', 'Đang khởi động...');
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
    statsEl.textContent = `${S.tasks.length} ${tx('kèo tổng cộng', 'việc')} · ${pinnableNicks().length} ${tx('nick sẵn sàng', 'nick khả dụng')}`;
  }
  document.querySelectorAll('.col').forEach((col) => {
    const st = col.dataset.status;
    const items = S.tasks.filter((t) => t.status === st);
    col.querySelector('.count').textContent = items.length;
    const body = col.querySelector('.col-body');
    const emptyMsg =
      st === 'todo'
        ? tx('Trống trơn. Bấm "+ Lên kèo mới" góc trên nha.', 'Chưa có việc chờ giao.')
        : st === 'running'
        ? tx('Chưa có đội nào đang cày.', 'Chưa có việc đang chạy.')
        : tx('Chưa chốt xong kèo nào.', 'Chưa có việc hoàn thành.');
    body.replaceChildren(...(items.length ? items.map(taskCard) : [h('div', { class: 'empty-col' }, emptyMsg)]));
  });
}

function taskCard(t) {
  const chatBadge = t.conversationId ? tx('Chat có sẵn', 'Đã gắn chat') : tx('Chat mới', 'Tạo chat mới');
  return h(
    'div',
    {
      class: `card ${S.current && S.current.id === t.id ? 'selected' : ''}`,
      onclick: () => {
        if (S.current && S.current.id === t.id && !$('#drawer-backdrop').hidden) return;
        if (!confirmDiscardIfDirty()) return;
        openDrawer(t.id);
      },
    },
    h('div', { class: 'card-top' }, h('span', { class: 'card-tag' }, statusLabel(t.status)), h('span', {}, fmtTime(t.updatedAt))),
    h('div', { class: 'card-title' }, t.title || tx('Kèo chưa đặt tên', '(chưa đặt tên)')),
    h(
      'div',
      { class: 'card-foot' },
      h('span', {}, `${t.agents.length} agent · ${chatBadge}`),
      h('span', { class: 'card-open-hint' }, tx('Phóng to', 'Mở rộng'))
    )
  );
}

/* ---------- zoomed task modal ---------- */
function setDirty(flag) {
  const next = Boolean(flag);
  if (next) S.editRev += 1;
  S.dirty = next;
  const pill = $('#d-dirty');
  if (pill) pill.hidden = !S.dirty;
}

function confirmDiscardIfDirty() {
  if (!S.current || !S.dirty) return true;
  return window.confirm(tx('Kèo này đang sửa dở chưa lưu. Đóng luôn và bỏ phần vừa sửa?', 'Việc này có thay đổi chưa lưu. Đóng và bỏ thay đổi?'));
}

function resetDeleteConfirm() {
  S.confirmDeleteId = null;
  clearTimeout(S.timers.deleteConfirm);
  const btn = $('#d-delete');
  if (btn) {
    btn.textContent = tx('Xoá kèo', 'Xoá');
    btn.classList.remove('confirming');
  }
}

function blankTask() {
  const firstNick = defaultFirstNickId();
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
      `${pinnable.length} nick sẵn sàng · ${pairs} model còn mana`,
      `${pinnable.length} nick khả dụng · ${pairs} model còn lượt`
    );
  }
  return `${S.available.length} model`;
}

function openDrawer(id) {
  S.drawerToken += 1;
  const found = id ? S.tasks.find((x) => x.id === id) : null;
  const base = found || blankTask();
  S.current = JSON.parse(JSON.stringify(base));
  if (!S.current.project && S.ag.conversationsDir) {
    S.current.project = S.ag.conversationsDir;
  }
  S.current.chatMode = S.current.conversationId ? 'existing' : S.current.chatMode || 'new';
  ensureAgentNickDefaults(S.current);
  S.lastSeq = 0;
  resetDeleteConfirm();
  setDirty(false);
  if (S.view === 'office') api.officeHide();
  $('#drawer-backdrop').hidden = false;
  $('#drawer').hidden = false;
  fillDrawer();
  loadAgConversations(S.current.project);
  renderBoard();
  if (!id) $('#d-title').focus();
}

function closeDrawer() {
  S.drawerToken += 1;
  $('#drawer').hidden = true;
  $('#drawer-backdrop').hidden = true;
  S.current = null;
  setDirty(false);
  resetDeleteConfirm();
  clearTimeout(S.timers.chat);
  renderBoard();
  if (S.view === 'office' && S.office && S.office.running && $('#theme-pop').hidden) placeOffice();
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
        `Đang trỏ vào phiên chat AG (${t.conversationId.slice(0, 8)}). Copy prompt xong dán thẳng vô cuộc chat đó trong Antigravity để chạy tiếp.`,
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
            'Đang để chế độ Tạo chat mới: bấm Chốt giao việc sẽ tự mở cuộc chat mới tinh trong Antigravity.',
            'Chế độ tạo chat mới: bấm Giao việc để tự mở cuộc trò chuyện mới trong Antigravity.'
          )
        : tx(
            'Đang để chế độ Tạo chat mới: bấm Copy prompt hoặc Chốt giao việc rồi mở chat mới trong Antigravity dán vô là chạy.',
            'Chế độ tạo chat mới: copy prompt và dán vào cuộc trò chuyện mới trong Antigravity.'
          );
    }
  }
}

function hasAgSlot2Agent(task) {
  if (!task || !Array.isArray(task.agents)) return false;
  return task.agents.some((a) => {
    const n = findNick(a.nickId);
    return Boolean(n && n.authMode === 'ag-profile');
  });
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
  statusBtn.textContent = t.status === 'done' ? tx('Mở cày lại', 'Mở lại') : tx('Chốt xong', 'Đánh dấu xong');
  statusBtn.hidden = !t.id || t.status === 'todo';

  $('#d-delete').hidden = !t.id;
  $('#d-delete').disabled = Boolean(S.dispatching);
  resetDeleteConfirm();

  const ag2Btn = $('#d-copy-ag2');
  if (ag2Btn) ag2Btn.hidden = !hasAgSlot2Agent(t);

  const copyBtn = $('#d-copy');
  if (copyBtn && !copyBtn.classList.contains('copied')) {
    copyBtn.textContent = 'Copy prompt';
  }

  const dispatchBtn = $('#d-dispatch');
  const isNewChat = t.chatMode !== 'existing' && !t.conversationId;
  dispatchBtn.textContent =
    S.ag.connected && isNewChat ? tx('Chốt giao việc (Mở chat AG)', 'Giao việc') : tx('Chốt giao việc (Copy)', 'Giao việc (copy)');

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

function nickSelect(agent, onPick) {
  const pinnable = pinnableNicks();
  const sel = h('select', { class: 'nick-select', title: 'Chọn Nick thực thi cho agent này', onchange: (e) => onPick(e.target.value) });
  if (!pinnable.length) {
    sel.append(h('option', { value: '' }, tx('— Chưa có nick nào login —', '— Chưa có nick khả dụng —')));
  } else {
    sel.append(h('option', { value: '' }, tx('— Chọn nick chạy —', '— Chọn nick —')));
    pinnable.forEach((n) => {
      const cnt = nickAvailableModels(n).length;
      sel.append(
        h(
          'option',
          { value: n.id },
          `${n.label} · [${nickProviderLabel(n.provider)}]${cnt ? ` (${cnt} model)` : ' (cạn mana)'}`
        )
      );
    });
  }
  if (agent.nickId && !pinnable.some((n) => n.id === agent.nickId)) {
    const stale = findNick(agent.nickId);
    const suffix = stale && stale.label && stale.label !== agent.nickId ? ` (${stale.label})` : '';
    sel.append(h('option', { value: agent.nickId }, `[Cần login lại] ${agent.nickId}${suffix}`));
  }
  sel.value = agent.nickId || '';
  return sel;
}

function modelSelect(agent, nick, onPick) {
  const sel = h('select', { class: 'model-select', title: 'Chọn Model trên nick này', onchange: (e) => onPick(e.target.value) });
  const sourceAvail = S.nicks.length ? (nick ? nickAvailableModels(nick) : []) : S.available;
  const emptyText =
    S.nicks.length && !nick
      ? tx('— Chọn nick ở trên trước —', '— Chọn nick trước —')
      : sourceAvail.length
      ? tx('— Chọn model còn mana —', '— Chọn model còn lượt —')
      : tx('— Nick này đang cạn mana —', '— Nick chưa có model còn lượt —');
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
            m.quotaPercent !== null && m.quotaPercent !== undefined && m.quotaPercent < 25 ? ' (sắp cạn)' : ''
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

      return h(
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
              a.model = nextAvail[0] ? nextAvail[0].id : '';
              if (!a.name || /^(gpt|gemini|claude|other)-\d+$/.test(a.name)) a.name = '';
            } else if (!a.model && nextAvail[0]) {
              a.model = nextAvail[0].id;
            }
            setDirty(true);
            renderAgents();
            const ag2Btn = $('#d-copy-ag2');
            if (ag2Btn) ag2Btn.hidden = !hasAgSlot2Agent(S.current);
          }),
          h(
            'button',
            {
              type: 'button',
              class: 'icon-btn',
              title: tx('Bỏ agent này', 'Xoá agent'),
              onclick: () => {
                S.current.agents.splice(i, 1);
                setDirty(true);
                renderAgents();
                const ag2Btn = $('#d-copy-ag2');
                if (ag2Btn) ag2Btn.hidden = !hasAgSlot2Agent(S.current);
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
                  ? `5h: ${m.quotaRemaining}`
                  : (m.provider || providerOf(m.id)) === 'gpt'
                  ? tx('Theo gói GPT/Codex', 'Lượt theo gói GPT/Codex')
                  : tx('Mana riêng', 'Lượt riêng')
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
                  ? `${nickAvailableModels(nick).length} model sẵn sàng`
                  : nick.pinReason || 'Chưa login nick này'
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
              tx(
                'Pool agy-byom chỉ active 1 nick mỗi lượt. Muốn chạy 2 nick cùng lúc hãy chọn cặp Codex #1 + Codex #2 ở tab Tài khoản.',
                'Pool agy-byom chỉ active 1 tài khoản mỗi lượt; hãy dùng Codex #1 + Codex #2 để chạy song song.'
              )
            )
          : null,
        h('input', {
          placeholder: tx('Giao việc cụ thể cho agent này (VD: Sửa phần UI bảng việc)', 'Nhiệm vụ của agent này'),
          value: a.mission,
          oninput: (e) => {
            a.mission = e.target.value;
            setDirty(true);
          },
        })
      );
    })
  );
}

function renderErrors(errors) {
  const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
  $('#d-errors').replaceChildren(...(list.length ? [h('div', { class: 'msg' }, h('ul', {}, list.map((e) => h('li', {}, e))))] : []));
}

async function writeClipboardReliable(text) {
  const str = String(text || '');
  if (!str) throw new Error('Nội dung prompt trống');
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
    toast(tx('Đã lưu nháp ngon lành.', 'Đã lưu việc'));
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

    btn.textContent = tx('Đã copy xong!', 'Đã copy!');
    btn.classList.add('copied');
    clearTimeout(S.timers.copyBtn);
    S.timers.copyBtn = setTimeout(() => {
      btn.classList.remove('copied');
      btn.textContent = 'Copy prompt';
    }, 2200);

    if (v && !v.ok && Array.isArray(v.errors) && v.errors.length) {
      toast(tx('Đã copy prompt vô clipboard! (Có vài chỗ chưa điền đủ mình ghi chú ở trên nha)', 'Đã copy prompt (kèm lưu ý kiểm tra).'));
    } else {
      toast(
        saved.conversationId
          ? tx('Đã copy prompt! Qua Antigravity dán thẳng vô phiên chat đã chọn là chạy.', 'Đã copy prompt cho cuộc trò chuyện đã chọn.')
          : tx('Đã copy prompt! Mở chat mới trong Antigravity rồi dán vô là chạy.', 'Đã copy prompt. Dán vào chat Antigravity.')
      );
    }
  } catch (e) {
    toast(e.message || 'Không copy được prompt');
  } finally {
    S.saving = false;
    btn.disabled = false;
  }
}

async function copySecondaryAgPrompt() {
  if (!S.current || typeof api.secondaryAgPrompt !== 'function') return;
  const snap = snapshotTaskFromDrawer({ autoFillDefaults: true });
  if (!snap) return;
  try {
    const text = await api.secondaryAgPrompt(snap);
    if (!text) {
      toast(tx('Chưa có agent nào ghim vô Cửa sổ AG #2.', 'Chưa có agent dùng Cửa sổ AG #2.'));
      return;
    }
    await writeClipboardReliable(text);
    toast(tx('Đã copy phần prompt riêng cho Cửa sổ Antigravity #2!', 'Đã copy prompt riêng cho Antigravity #2.'));
  } catch (e) {
    toast(e.message || 'Không copy được prompt AG #2');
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
      toast(v.errors[0] || tx('Kiểm tra lại thông tin kèo trước khi chốt giao nha.', 'Vui lòng điền đủ thông tin trước khi giao việc.'));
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
        toast(tx(`Chưa tự mở được chat (${e.message}), đã copy sẵn prompt vô clipboard!`, `Không mở được chat (${e.message}). Đã copy prompt.`));
      }
    } else {
      await writeClipboardReliable(text);
      toast(
        runningTask.conversationId
          ? tx(`Đã copy prompt & gắn chat (${runningTask.conversationId.slice(0, 8)}) — dán vô chat đó trong Antigravity nha!`, 'Đã copy prompt cho cuộc trò chuyện đã chọn.')
          : tx('Đã copy prompt! Mở chat mới trong Antigravity rồi dán vô để bắt đầu cày.', 'Đã copy prompt. Dán vào chat mới trong Antigravity.')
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
    btn.textContent = tx('Chốt xoá thiệt?', 'Chắc chắn xoá?');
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
    toast(tx('Đã tiễn kèo này đi.', 'Đã xoá việc'));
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
          r.runState === 'RUN_STATE_RUNNING' ? tx('đang cày trực tiếp', 'đang chạy') : tx('đang nghỉ chờ lệnh', 'đang chờ');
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

/* ---------- accounts: dual-slot parallel + nick hub ---------- */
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
  return h('div', { class: 'nick-quota' }, h('span', {}, total ? tx(`0/${total} model còn mana`, `0/${total} model còn lượt`) : tx('Chưa có model', 'Chưa có model khả dụng')));
}

async function handleLoginNick(n, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await api.loginNick(n.id);
    toast((r && (r.hint || r.output)) || (r && r.ok !== false ? tx('Đã mở cửa sổ login!', 'Đã mở đăng nhập.') : 'Không mở được đăng nhập.'));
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
    toast((r && r.hint) || tx('Đã mở cửa sổ login cho Slot #2!', 'Đã mở đăng nhập cho tài khoản thứ 2.'));
    await refreshStatus();
    setTimeout(refreshStatus, 4500);
  } catch (e) {
    toast(e.message || 'Không khởi tạo được nick thứ 2');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderDualAccountsSection() {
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
  const anyReadyAg2 = [agProfile2, agApi2, agAdc2].find((n) => n && n.loggedIn && n.canPin) || null;
  const bothAgReady = Boolean(ag1.loggedIn && ag1.canPin && anyReadyAg2);

  const ag1Btn = h(
    'button',
    { type: 'button', class: 'btn small' },
    ag1.loggedIn ? tx('Mở / Đổi Acc AG #1', 'Mở AG #1') : tx('Login Acc AG #1', 'Đăng nhập AG #1')
  );
  ag1Btn.addEventListener('click', () => handleLoginNick(ag1, ag1Btn));

  // Slot 2 body depending on S.agSlot2Mode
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
        ? tx('Mở Cửa sổ AG #2 (Đang chạy song song)', 'Mở Cửa sổ AG #2')
        : tx('Mở & Login Google Acc #2 (Cửa sổ riêng)', 'Mở & Đăng nhập AG #2')
    );
    openBtn.addEventListener('click', () => ensureAndLoginSlotNick(targetNick, openBtn));
    ag2ActionArea = h(
      'div',
      { class: 'slot-inline-form' },
      h(
        'div',
        { class: 'muted small' },
        tx(
          'Mở một cửa sổ Antigravity thứ 2 hoàn toàn độc lập (--user-data-dir riêng). Login thẳng bằng Google Acc #2 trên cửa sổ đó để xài song song 2 cửa sổ AG cùng lúc.',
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
        toast(tx('Dán API key hợp lệ (tối thiểu 8 ký tự) nha.', 'Nhập API key hợp lệ.'));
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
        toast(tx('Đã lên sóng Gemini #2! Giao chung 1 kèo /swarm với Acc #1 được ngay.', 'Đã lưu Gemini #2 song song.'));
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
          'Dùng API Key lấy từ Google AI Studio của nick Google thứ 2: gọi được cả Acc #1 lẫn Acc #2 chạy song song ngay trong CÙNG 1 khung chat /swarm.',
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
        toast(tx('Điền GCP Project ID trước nha.', 'Nhập GCP Project ID.'));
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

  const agDualCard = h(
    'div',
    { class: 'dual-card p-gemini' },
    h(
      'div',
      { class: 'dual-card-head' },
      h('b', {}, 'Antigravity (Gemini) · 2 Acc Song Song'),
      bothAgReady
        ? badge(tx('2/2 acc chạy song song', '2/2 sẵn sàng'), 'ok')
        : ag1.loggedIn
        ? badge(tx('1/2 acc đã login', '1/2 đã đăng nhập'), 'warn')
        : badge(tx('0/2 acc', 'chưa đăng nhập'), 'bad')
    ),
    h(
      'div',
      { class: 'dual-slots' },
      // Slot 1
      h(
        'div',
        { class: 'dual-slot' },
        h(
          'div',
          { class: 'slot-top' },
          h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, ag1.label || 'Antigravity #1')),
          badge(ag1.loggedIn ? tx('Đã vào việc', 'Đã đăng nhập') : tx('Chưa login', 'Chưa đăng nhập'), ag1.loggedIn ? 'ok' : 'bad')
        ),
        h('div', { class: 'nick-meta' }, nickQuotaSummary(ag1), ag1Btn)
      ),
      // Slot 2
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
            h('span', {}, (activeAg2 && activeAg2.label) || 'Antigravity / Gemini #2')
          ),
          activeAg2 && activeAg2.loggedIn && activeAg2.canPin
            ? badge(tx('Sẵn sàng song song', 'Sẵn sàng'), 'ok')
            : badge(tx('Bấm bên dưới để login Acc #2', 'Chưa cấu hình Acc #2'), 'warn')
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
  const cx2 =
    S.nicks.find((n) => n.id === 'codex-slot-2') ||
    S.nicks.find((n) => n.authMode === 'codex-home') ||
    null;

  const bothCxReady = Boolean(cx1.loggedIn && cx1.canPin && cx2 && cx2.loggedIn && cx2.canPin);

  const cx1Btn = h(
    'button',
    { type: 'button', class: 'btn small' },
    cx1.loggedIn ? tx('Đổi / Login lại Codex #1', 'Đăng nhập lại Codex #1') : tx('Login Acc Codex #1', 'Đăng nhập Codex #1')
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
    cx2 && cx2.loggedIn ? tx('Đổi / Login lại Codex #2', 'Đăng nhập lại Codex #2') : tx('Login Acc Codex #2 (Song song)', 'Đăng nhập Codex #2')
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
        ? badge(tx('2/2 acc chạy song song', '2/2 sẵn sàng'), 'ok')
        : cx1.loggedIn || (cx2 && cx2.loggedIn)
        ? badge(tx('1/2 acc đã login', '1/2 đã đăng nhập'), 'warn')
        : badge(tx('0/2 acc', 'chưa đăng nhập'), 'bad')
    ),
    h(
      'div',
      { class: 'dual-slots' },
      // Codex Slot 1
      h(
        'div',
        { class: 'dual-slot' },
        h(
          'div',
          { class: 'slot-top' },
          h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, cx1.label || 'Codex #1 (Chính)')),
          badge(cx1.loggedIn ? tx('Đã vào việc', 'Đã đăng nhập') : tx('Chưa login', 'Chưa đăng nhập'), cx1.loggedIn ? 'ok' : 'bad')
        ),
        h(
          'div',
          { class: 'muted small' },
          tx('Dùng phiên ~/.codex gốc trên máy (dùng chung cho cả Codex CLI & review MCP).', 'Phiên đăng nhập Codex CLI mặc định (~/.codex).')
        ),
        h('div', { class: 'nick-meta' }, nickQuotaSummary(cx1), cx1Btn)
      ),
      // Codex Slot 2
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
            h('span', {}, (cx2 && cx2.label) || 'Codex #2 (Song song)')
          ),
          cx2 && cx2.loggedIn && cx2.canPin
            ? badge(tx('Sẵn sàng song song', 'Sẵn sàng'), 'ok')
            : badge(tx('Chưa login Acc #2', 'Chưa đăng nhập'), 'warn')
        ),
        h(
          'div',
          { class: 'slot-inline-form' },
          h(
            'div',
            { class: 'muted small' },
            tx(
              'Cô lập hoàn toàn bằng thư mục CODEX_HOME riêng (~/.agy-team/nicks/codex-slot-2). Chạy song song cùng lúc với Acc Codex #1 trên 2 nhánh riêng.',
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
    btn.textContent = tx('Xoá thiệt?', 'Chắc chắn?');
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
    const cat = await api.deleteNick(n.id);
    applyNickCatalog(cat);
    renderDualAccountsSection();
    renderNickHub();
    if (S.current) renderAgents();
    renderBoard();
    toast(tx(`Đã xoá hồ sơ "${n.label}".`, `Đã xoá nick "${n.label}"`));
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
    badge(tx(`${pinnableCount} nick ghim chạy ngay được`, `${pinnableCount} nick khả dụng`), pinnableCount >= 2 ? 'ok' : pinnableCount ? 'warn' : 'bad'),
    badge(`${S.nicks.length} hồ sơ`, '')
  );

  if (!S.nicks.length) {
    listEl.replaceChildren(h('div', { class: 'muted small' }, 'Chưa có hồ sơ nick nào.'));
    return;
  }

  listEl.replaceChildren(
    ...S.nicks.map((n) => {
      const loginBtnLabel =
        n.authMode === 'byom-chatgpt' && n.loggedIn
          ? tx('Bật active', 'Kích hoạt')
          : n.authMode === 'ag-profile'
          ? tx('Mở cửa sổ', 'Mở AG riêng')
          : tx('Login', 'Đăng nhập');
      const loginBtn = h('button', { type: 'button', class: 'btn small' }, loginBtnLabel);
      loginBtn.addEventListener('click', () => handleLoginNick(n, loginBtn));

      let delBtn = null;
      if (!n.builtIn) {
        const confirming = S.confirmDeleteNickId === n.id;
        delBtn = h(
          'button',
          { type: 'button', class: `btn ghost danger small ${confirming ? 'confirming' : ''}` },
          confirming ? tx('Xoá thiệt?', 'Chắc chắn?') : 'Xoá'
        );
        delBtn.addEventListener('click', () => handleDeleteNick(n, delBtn));
      }

      return h(
        'div',
        { class: `nick-item p-${nickColorKey(n)}` },
        h(
          'div',
          { class: 'nick-item-top' },
          h('div', { class: 'nick-item-title' }, h('span', {}, n.label || n.id)),
          h(
            'div',
            { class: 'nick-badges' },
            badge(authModeReadable(n.authMode), ''),
            badge(n.loggedIn ? tx('Đã login', 'Đã đăng nhập') : tx('Chưa login', 'Chưa đăng nhập'), n.loggedIn ? 'ok' : 'bad'),
            badge(n.canPin ? tx('Ghim độc lập', 'Ghim được') : tx('Chưa ghim được', 'Chưa ghim'), n.canPin ? 'ok' : 'warn')
          )
        ),
        h(
          'div',
          { class: 'nick-meta' },
          h('span', { class: n.canPin ? 'muted small' : 'warn-text small' }, n.pinReason || '')
        ),
        h('div', { class: 'nick-meta' }, nickQuotaSummary(n), h('div', { class: 'nick-actions' }, loginBtn, delBtn))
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
      toast(tx('Đặt tên cho nick Codex phụ trước nha.', 'Nhập tên hiển thị cho nick Codex.'));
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
      renderDualAccountsSection();
      renderNickHub();
      const lr = await api.loginNick(id);
      toast((lr && lr.hint) || 'Đã tạo nick Codex độc lập và mở cửa sổ login.');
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
      toast(tx('Đặt tên cho cửa sổ Antigravity phụ trước nha.', 'Nhập tên cửa sổ Antigravity riêng.'));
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
      renderDualAccountsSection();
      renderNickHub();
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
      toast(tx('Đặt tên cho nick API Key trước nha.', 'Nhập tên hiển thị cho nick API Key.'));
      labelInput.focus();
      return;
    }
    if (!defaultModel) {
      toast(tx('Điền tên Model mặc định (VD: gemini-2.5-pro).', 'Nhập Model mặc định.'));
      modelInput.focus();
      return;
    }
    if (!apiKey || apiKey.length < 8) {
      toast(tx('API key phải dài ít nhất 8 ký tự nha.', 'Nhập API key hợp lệ.'));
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
      toast(tx('Đã lưu nick API Key riêng ngon lành!', 'Đã thêm nick API Key riêng.'));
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
      toast(tx('Đặt tên cho nick ADC trước nha.', 'Nhập tên nick Google Cloud ADC.'));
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
      renderDualAccountsSection();
      renderNickHub();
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
      toast(tx('Đã mở trình duyệt login ChatGPT. Xong bấm "Check lại mana" góc trên nha.', 'Đã mở đăng nhập ChatGPT vào pool agy-byom.'));
      setTimeout(refreshStatus, 5000);
    } catch (e) {
      toast(e.message || 'Không mở được đăng nhập ChatGPT');
    } finally {
      btn.disabled = false;
    }
  });
}

/* ---------- system surface cards ---------- */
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
          title: done ? `${label}: đã đăng nhập (bấm để login lại)` : `Login ${label}`,
        },
        h('span', { class: 'surface-label' }, label),
        h('span', { class: 'surface-state' }, done ? tx('Đã login', 'Đã đăng nhập') : tx('Bấm login', 'Đăng nhập'))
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
  $('#models-time').textContent = S.capturedAt
    ? `${tx('Check lần cuối:', 'Cập nhật lúc')} ${fmtTime(S.capturedAt)}`
    : tx('Chưa check mana lần nào', 'Chưa có dữ liệu lượt dùng');
  const presets = await ensurePresets();
  renderDualAccountsSection();
  renderNickHub();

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
      ? badge(tx('Full 3 cửa', 'Đủ 3 nơi'), 'ok')
      : anyDone(o)
      ? badge(tx('Đã login 1 phần', 'Thiếu nơi'), 'warn')
      : badge(tx('Chưa login', 'Chưa đăng nhập'), 'bad');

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
              badge(a.active ? tx('đang gánh', 'đang dùng') : a.status, a.status === 'connected' ? 'ok' : 'warn'),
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
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small', onclick: () => runAction(api.loginChatGPT, 'Đã mở cửa sổ login ChatGPT.') }, '+ Thêm nick GPT vào Pool'))
  );

  const agCard = acctCard(
    'gemini',
    'Antigravity Gốc (Google)',
    headBadge(sf.antigravity),
    surfaceRow('antigravity', sf.antigravity),
    h('div', { class: 'small muted' }, tx('Mana Gemini trên phiên chính', 'Hạn mức Gemini')),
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
    gh.loggedIn ? badge(gh.account || 'đã login', 'ok') : headBadge(sf.github),
    surfaceRow('github', sf.github),
    h(
      'div',
      { class: 'muted small' },
      gh.loggedIn
        ? tx('Đã thông chốt GitHub CLI — Văn phòng 3D đẩy PR & kéo repo ngon lành.', 'GitHub CLI đã kết nối.')
        : tx('Bấm ô CLI để login GitHub cho Văn phòng 3D.', 'Bấm CLI để đăng nhập GitHub CLI.')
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
  btn.disabled = true;
  try {
    const r = await api.refreshModelsLive();
    toast(tx(`Đã làm mới mana (${r.count} model sẵn sàng)!`, `Đã cập nhật lượt dùng (${r.count} model)`));
  } catch (e) {
    const fallbackPrompt = await api.refreshModelsPrompt();
    await writeClipboardReliable(fallbackPrompt);
    toast(tx(`Không quét trực tiếp được (${e.message}), đã copy prompt nhờ AG quét giúp.`, `Đã copy prompt cập nhật model.`));
  } finally {
    btn.disabled = false;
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
      }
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
    if (e.key === 'Escape' && !$('#drawer-backdrop').hidden) {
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
      loadAgConversations(dir);
    }
    toast(tx('Đã trỏ thẳng về folder conversations hiện tại của Antigravity!', 'Đã đặt về thư mục conversations của Antigravity.'));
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
    toast(tx(`Đã quét lại folder conversations (${S.agConvs.length} phiên chat).`, `Đã làm mới (${S.agConvs.length} phiên chat).`));
  });
  $('#d-open-ag').addEventListener('click', () => {
    runAction(api.openAntigravity, tx('Đã gọi mở Antigravity!', 'Đã mở Antigravity'));
  });

  $('#d-link').addEventListener('change', (e) => {
    if (!S.current) return;
    const chosen = e.target.value;
    S.current.conversationId = chosen || null;
    S.current.chatMode = chosen ? 'existing' : 'existing';
    setDirty(true);
    renderConvSelector();
    setupChat();
  });

  $('#d-add-agent').addEventListener('click', () => {
    if (!S.current) return;
    const nId = defaultFirstNickId();
    S.current.agents.push({ name: '', nickId: nId, model: defaultModelForNick(nId), mission: '' });
    setDirty(true);
    renderAgents();
  });

  $('#d-save').addEventListener('click', saveDraft);
  $('#d-copy').addEventListener('click', copyPrompt);
  $('#d-copy-ag2').addEventListener('click', copySecondaryAgPrompt);
  $('#d-dispatch').addEventListener('click', dispatch);
  $('#d-status').addEventListener('click', toggleDone);
  $('#d-delete').addEventListener('click', deleteCurrent);

  $('#btn-refresh-models').addEventListener('click', refreshModels);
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
      toast(tx('Đã đổi floor. Tắt rồi bật lại văn phòng để nhận diện nha.', 'Đã đổi floor. Khởi động lại văn phòng để áp dụng.'));
      enterOffice();
    }
  });

  window.addEventListener('resize', () => {
    if (S.view === 'office' && S.office && S.office.running && $('#drawer-backdrop').hidden && $('#theme-pop').hidden) {
      placeOffice();
    }
  });

  initThemePicker();
  initNickForm();
  ensurePresets();
  applyLangUI();
  view('board');

  S.ag = await api.agInfo();
  updateConnLabel();
  await Promise.all([loadTasks(), loadAgConversations(S.ag.conversationsDir), refreshStatus()]);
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
  copyCurrentPrompt: () => copyPrompt(),
};

init();
