'use strict';

/* global api */ // exposed by preload via contextBridge as window.api
const $ = (s) => document.querySelector(s);

const S = {
  view: 'board',
  tasks: [],
  models: [],
  available: [],
  capturedAt: null,
  status: null,
  ag: { connected: false },
  current: null, // task being edited (copy)
  lastSeq: 0,
  timers: {},
};

const PROVIDER = { gpt: 'GPT', gemini: 'Gemini', claude: 'Claude', other: 'Khác' };
const STATUS_LABEL = { todo: 'Chờ giao', running: 'Đang chạy', done: 'Xong' };

/* ---------- helpers ---------- */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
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
function modelInfo(id) {
  return S.models.find((m) => m.id === id) || null;
}
function displayName(id) {
  const m = modelInfo(id);
  return m ? m.displayName : id;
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
  S.timers.toast = setTimeout(() => (el.hidden = true), 2600);
}
function quotaBar(pct) {
  const bar = h('span', { class: `bar ${pct !== null && pct < 25 ? 'low' : ''}` }, h('i'));
  bar.firstChild.style.width = `${pct === null ? 100 : Math.max(2, pct)}%`;
  return bar;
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

function taskCard(t) {
  return h(
    'div',
    { class: `card ${S.current && S.current.id === t.id ? 'selected' : ''}`, onclick: () => openDrawer(t.id) },
    h('div', { class: 'card-title' }, t.title || '(chưa đặt tên)'),
    h('div', { class: 'card-project mono' }, basename(t.project) || 'chưa chọn project'),
    h('div', { class: 'chips' }, t.agents.map((a) => h('span', { class: `chip p-${providerOf(a.model)}` }, displayName(a.model) || '?'))),
    h('div', { class: 'card-foot' }, h('span', {}, `${t.agents.length} agent`), h('span', {}, fmtTime(t.updatedAt)))
  );
}

/* ---------- drawer ---------- */
function blankTask() {
  return { id: null, title: '', project: '', goal: '', agents: [{ name: '', model: '', mission: '' }], codexReview: true, status: 'todo', conversationId: null };
}

function openDrawer(id) {
  const t = id ? S.tasks.find((x) => x.id === id) : blankTask();
  S.current = JSON.parse(JSON.stringify(t));
  S.lastSeq = 0;
  $('#drawer').hidden = false;
  fillDrawer();
  renderBoard();
  if (!id) $('#d-title').focus();
}

function closeDrawer() {
  $('#drawer').hidden = true;
  S.current = null;
  clearTimeout(S.timers.chat);
  renderBoard();
}

function fillDrawer() {
  const t = S.current;
  $('#d-title').value = t.title;
  $('#d-project').value = t.project;
  $('#d-goal').value = t.goal;
  $('#d-codex').checked = t.codexReview;
  $('#d-errors').replaceChildren();
  $('#d-avail').textContent = `${S.available.length} model còn lượt`;
  renderAgents();
  $('#d-status').textContent = t.status === 'done' ? 'Mở lại' : t.status === 'running' ? 'Đánh dấu xong' : 'Đánh dấu xong';
  $('#d-status').hidden = !t.id || t.status === 'todo';
  $('#d-delete').hidden = !t.id;
  $('#d-dispatch').textContent = S.ag.connected ? 'Giao việc' : 'Giao việc (copy)';
  $('#d-dispatch').title = S.ag.connected ? 'Mở chat Antigravity mới với prompt này' : 'Copy prompt và chuyển sang Đang chạy; dán vào chat Antigravity';
  setupChat();
}

function readDrawer() {
  const t = S.current;
  t.title = $('#d-title').value.trim();
  t.project = $('#d-project').value.trim();
  t.goal = $('#d-goal').value.trim();
  t.codexReview = $('#d-codex').checked;
}

function modelSelect(agent, onPick) {
  const sel = h('select', { onchange: (e) => onPick(e.target.value) });
  sel.append(h('option', { value: '' }, '— chọn model còn lượt —'));
  for (const p of ['gpt', 'gemini', 'claude', 'other']) {
    const list = S.available.filter((m) => m.provider === p);
    if (!list.length) continue;
    const og = h('optgroup', { label: PROVIDER[p] });
    list.forEach((m) => og.append(h('option', { value: m.id }, `${m.displayName}${m.quotaRemaining ? ` · ${m.quotaRemaining}` : ''}${m.quotaPercent !== null && m.quotaPercent < 25 ? ' ⚠' : ''}`)));
    sel.append(og);
  }
  if (agent.model && !S.available.some((m) => m.id === agent.model)) {
    sel.append(h('option', { value: agent.model }, `${displayName(agent.model)} · hết lượt / chưa đăng nhập`));
  }
  sel.value = agent.model || '';
  return sel;
}

function renderAgents() {
  const wrap = $('#d-agents');
  wrap.replaceChildren(
    ...S.current.agents.map((a, i) => {
      const p = providerOf(a.model);
      const m = modelInfo(a.model);
      const name = a.name || `${p}-${i + 1}`;
      const row = h(
        'div',
        { class: `agent p-${p}` },
        h(
          'div',
          { class: 'agent-top' },
          h('span', { class: 'agent-name', title: 'Tên agent trên swarm' }, `@${name}`),
          modelSelect(a, (v) => {
            a.model = v;
            if (!a.name || /^(gpt|gemini|claude|other)-\d+$/.test(a.name)) a.name = '';
            renderAgents();
          }),
          h('button', { class: 'icon-btn', title: 'Bỏ agent', onclick: () => { S.current.agents.splice(i, 1); renderAgents(); } }, '×')
        ),
        a.model && m
          ? h(
              'div',
              { class: 'quota' },
              quotaBar(m.quotaPercent),
              h('span', {}, m.quotaRemaining ? `5h còn ${m.quotaRemaining}` : m.provider === 'gpt' ? 'lượt theo gói ChatGPT' : 'không rõ lượt'),
              m.quotaRemaining ? h('span', {}, fmtReset(m.quotaResets)) : null,
              m.weeklyRemaining ? h('span', {}, `tuần ${m.weeklyRemaining}`) : null
            )
          : null,
        h('input', { placeholder: 'Nhiệm vụ của agent này', value: a.mission, oninput: (e) => (a.mission = e.target.value) })
      );
      return row;
    })
  );
}

async function saveCurrent() {
  readDrawer();
  const saved = await api.saveTask(S.current);
  S.current = JSON.parse(JSON.stringify(saved));
  await loadTasks();
  return saved;
}

async function validateCurrent() {
  readDrawer();
  const v = await api.validateTask(S.current);
  $('#d-errors').replaceChildren(...(v.ok ? [] : [h('div', { class: 'msg' }, h('ul', {}, v.errors.map((e) => h('li', {}, e))))]));
  return v.ok;
}

async function copyPrompt() {
  if (!(await validateCurrent())) return;
  const t = await saveCurrent();
  await api.copy(await api.taskPrompt(t));
  toast('Đã copy prompt. Dán vào chat Antigravity.');
}

async function dispatch() {
  if (!(await validateCurrent())) return;
  let t = await saveCurrent();
  const text = await api.taskPrompt(t);
  if (S.ag.connected) {
    $('#d-dispatch').disabled = true;
    try {
      const r = await api.agCreate({ title: `Việc: ${t.title}`, model: 'gemini-4-hydrogen-high', prompt: text });
      t.conversationId = r.id;
      toast('Đã mở chat mới trong Antigravity');
    } catch (e) {
      await api.copy(text);
      toast(`Không mở được chat (${e.message}). Đã copy prompt.`);
    } finally {
      $('#d-dispatch').disabled = false;
    }
  } else {
    await api.copy(text);
    toast('Đã copy prompt. Dán vào chat Antigravity; gắn phiên swarm ở dưới khi nó chạy.');
  }
  t.status = 'running';
  S.current = t;
  await saveCurrent();
  fillDrawer();
}

async function toggleDone() {
  readDrawer();
  S.current.status = S.current.status === 'done' ? 'running' : 'done';
  await saveCurrent();
  fillDrawer();
}

async function deleteCurrent() {
  if (!S.current || !S.current.id) return;
  await api.deleteTask(S.current.id);
  closeDrawer();
  await loadTasks();
  toast('Đã xoá việc');
}

/* ---------- chat in drawer ---------- */
async function setupChat() {
  clearTimeout(S.timers.chat);
  const t = S.current;
  const linked = Boolean(t.conversationId);
  $('#d-chat-wrap').hidden = !linked;
  $('#d-link-wrap').hidden = linked || t.status === 'todo';
  $('#d-chat').replaceChildren();
  if (!linked && t.status !== 'todo') {
    const sessions = await api.swarmSessions();
    $('#d-link').replaceChildren(
      h('option', { value: '' }, sessions.length ? '— chọn phiên —' : 'Chưa có phiên swarm'),
      ...sessions.map((s) => h('option', { value: s.convId }, `${s.title} · ${s.memberCount} agent · ${fmtTime(s.updatedAt)}`))
    );
  }
  if (linked) pollChat();
}

async function pollChat() {
  clearTimeout(S.timers.chat);
  const t = S.current;
  if (!t || !t.conversationId) return;
  const box = $('#d-chat');
  const msgs = await api.swarmBoard(t.conversationId, S.lastSeq);
  if (S.lastSeq === 0 && !msgs.length) box.replaceChildren(h('div', { class: 'muted small' }, 'Chưa có tin nhắn swarm. Coordinator sẽ đăng khi giao việc cho agent.'));
  if (msgs.length) {
    if (S.lastSeq === 0) box.replaceChildren();
    msgs.forEach((m) => {
      box.append(h('div', { class: 'bubble' }, h('div', { class: 'bubble-head' }, h('b', {}, m.agent), `#${m.seq} · ${m.time || ''}`), h('div', { class: 'bubble-body' }, richText(m.text))));
      S.lastSeq = Math.max(S.lastSeq, m.seq);
    });
    box.scrollTop = box.scrollHeight;
  }
  if (S.ag.connected) {
    try {
      const r = await api.agRunState(t.conversationId);
      $('#d-run').textContent = r.runState === 'RUN_STATE_RUNNING' ? 'coordinator đang chạy' : 'coordinator đang chờ';
    } catch {
      $('#d-run').textContent = '';
    }
  }
  S.timers.chat = setTimeout(pollChat, 2500);
}

function richText(text) {
  const frag = document.createDocumentFragment();
  String(text).split(/(@[a-z0-9][a-z0-9_-]*)/g).forEach((tok) => {
    if (!tok) return;
    frag.append(tok.startsWith('@') ? h('span', { class: 'mention' }, tok) : document.createTextNode(tok));
  });
  return frag;
}

/* ---------- accounts ---------- */
function acctCard(provider, title, badge, ...body) {
  return h('div', { class: `acct p-${provider}` }, h('div', { class: 'acct-title' }, h('b', {}, title), badge), ...body);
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
      h('div', { class: 'line' }, h('span', { class: 'grow', title: g.names.join(', ') }, `${g.names.length} model · 5 giờ`), quotaBar(g.quotaPercent), h('span', {}, g.quotaRemaining || '?'), h('span', { class: 'muted small' }, g.quotaRemaining ? fmtReset(g.quotaResets) : 'không có giờ reset')),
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
  const st = S.status;
  const grid = $('#acct-grid');
  if (!st) {
    grid.replaceChildren(h('div', { class: 'muted' }, 'Đang kiểm tra…'));
    return;
  }
  const sf = st.surfaces || {};
  const by = st.byomAccounts;
  const gptAccounts = by.ok ? by.accounts : [];
  const connected = gptAccounts.filter((a) => a.status === 'connected');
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
    st.agy.nick2UserExists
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
    providerForm('anthropic', 'claude-opus-5.5')
  );

  const cx = st.codex;
  const codexCard = acctCard(
    'codex',
    'Codex',
    headBadge(sf.codex),
    surfaceRow('codex', sf.codex, { ideInstalled: Boolean(sf.codex && sf.codex.ideInstalled) }),
    h(
      'div',
      { class: 'lines' },
      h('div', { class: 'line' }, h('span', {}, 'Phiên bản CLI'), h('span', { class: 'muted' }, cx.version || '—')),
      h('div', { class: 'line' }, h('span', {}, 'Review qua MCP trong Antigravity'), badge(st.codexMcp.ok ? `${st.codexMcp.toolCount} tool` : 'chưa có', st.codexMcp.ok ? 'ok' : 'bad')),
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

  const presets = await api.presets();
  const otherCard = acctCard('other', 'Nhà cung cấp khác', badge('API key'), h('div', { class: 'muted small' }, 'OpenRouter, DeepSeek, Groq, Qwen… thêm qua gateway agy-byom. Key chỉ đi thẳng vào agy-byom, app không lưu.'), providerForm(null, '', presets));

  grid.replaceChildren(agCard, gpt, claudeCard, codexCard, ghCard, otherCard);
}


function providerForm(fixedPreset, defaultModel, presets = []) {
  const presetSel = fixedPreset ? null : h('select', {}, presets.filter((p) => p !== 'anthropic').map((p) => h('option', { value: p }, p)));
  const model = h('input', { placeholder: 'Model ID', value: defaultModel, class: 'mono' });
  const key = h('input', { type: 'password', placeholder: 'API key', autocomplete: 'off' });
  const btn = h('button', { class: 'btn small' }, fixedPreset ? 'Thêm API key Anthropic' : 'Thêm');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const r = await api.addProvider({ preset: fixedPreset || presetSel.value, model: model.value.trim(), apiKey: key.value });
      key.value = '';
      toast(r.ok ? 'Đã thêm. Bấm "Cập nhật lượt dùng" để thấy model mới.' : `Lỗi: ${r.output}`);
    } catch (e) {
      toast(e.message);
    } finally {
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

async function refreshModelsOld() {
  if (S.ag.connected) {
    try {
      await api.agCreate({ title: 'Cập nhật lượt dùng model', model: 'flash', prompt: await api.refreshModelsPrompt() });
      toast('Đã nhờ Antigravity cập nhật; vài giây nữa dữ liệu sẽ đổi.');
    } catch (e) {
      toast(e.message);
    }
  } else {
    await api.copy(await api.refreshModelsPrompt());
    toast('Đã copy prompt cập nhật. Dán vào chat Antigravity.');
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
  S.status = await api.statusAll();
  const m = await api.loadModels({ byom: S.status.byomAccounts });
  S.models = m.models;
  S.available = m.available;
  S.capturedAt = m.capturedAt;
  renderBoard();
  if (S.view === 'accounts') renderAccounts();
  if (S.current) $('#d-avail').textContent = `${S.available.length} model còn lượt`;
}

async function init() {
  document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => view(b.dataset.view)));
  $('#btn-new').addEventListener('click', () => {
    initThemePicker();
  view('board');
    openDrawer(null);
  });
  $('#d-close').addEventListener('click', closeDrawer);
  $('#d-add-agent').addEventListener('click', () => {
    S.current.agents.push({ name: '', model: '', mission: '' });
    renderAgents();
  });
  $('#d-pick').addEventListener('click', async () => {
    const p = await api.chooseProject($('#d-project').value);
    if (p) $('#d-project').value = p;
  });
  $('#d-copy').addEventListener('click', copyPrompt);
  $('#d-dispatch').addEventListener('click', dispatch);
  $('#d-status').addEventListener('click', toggleDone);
  $('#d-delete').addEventListener('click', deleteCurrent);
  $('#d-link').addEventListener('change', async (e) => {
    if (!e.target.value) return;
    readDrawer();
    S.current.conversationId = e.target.value;
    await saveCurrent();
    fillDrawer();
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
  $('#btn-new').addEventListener('click', () => api.officeHide());

  initThemePicker();
  view('board');
  S.ag = await api.agInfo();
  $('#conn').textContent = S.ag.connected ? 'Antigravity đã kết nối' : 'Antigravity: chế độ copy';
  $('#conn').classList.toggle('ok', S.ag.connected);
  await loadTasks();
  try {
    await api.refreshModelsLive();
  } catch {
    // keep the last snapshot
  }
  await refreshStatus();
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
