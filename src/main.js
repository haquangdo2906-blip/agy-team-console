'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, clipboard, shell } = require('electron');

const SELFTEST = process.argv.includes('--selftest');
const DEV_MODE = process.argv.includes('--dev') && !SELFTEST;

function initSelftestEnv() {
  if (!SELFTEST) return;
  if (!process.env.AGY_SELFTEST_REAL_ACCOUNTS) process.env.AGY_SELFTEST_DEMO_ACCOUNTS = '1';
  if (app && typeof app.setPath === 'function') {
    app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'agy-selftest-ud-')));
  }
  if (app && app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
    app.commandLine.appendSwitch('disable-renderer-backgrounding');
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  }
  if (process.env.AGY_TEAM_DATA) return;
  const demoDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-selftest-data-'));
  const demoProjDir = path.join(demoDataDir, 'demo-project');
  fs.mkdirSync(demoProjDir, { recursive: true });
  const nowIso = new Date().toISOString();
  fs.writeFileSync(
    path.join(demoDataDir, 'models.json'),
    JSON.stringify({
      capturedAt: nowIso,
      models: [
        { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', quotaRemaining: '82%', weeklyRemaining: '89%' },
        { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', quotaRemaining: '82%', weeklyRemaining: '89%' },
        { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', quotaRemaining: '82%', weeklyRemaining: '89%' },
        { id: 'claude-opus-5.5-high', displayName: 'Claude Opus 5.5 (High)', quotaRemaining: null, weeklyRemaining: '0%' },
      ],
    }, null, 2),
    'utf8'
  );
  const betaId = `ag-ck-${crypto.createHash('sha256').update('demo-ag-beta').digest('hex').slice(0, 16)}`;
  fs.writeFileSync(
    path.join(demoDataDir, 'tasks.json'),
    JSON.stringify({
      tasks: [
        {
          id: 'task-demo-1', title: 'Nâng cấp Tổng quan Cockpit & Ô Agent vuông', project: demoProjDir,
          goal: 'Chia 3 agent chạy song song trên 3 nick sẵn sàng và kiểm tra bằng Codex.',
          codexReview: true, status: 'todo', chatMode: 'new', conversationId: null, createdAt: nowIso, updatedAt: nowIso,
          agents: [
            { name: 'cockpit-backend', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Đọc SQLite chỉ-đọc và dựng lưới quota 2x2 chuẩn Cockpit.' },
            { name: 'cockpit-ui', nickId: betaId, model: 'gemini-4-carbon-high', mission: 'Thiết kế thẻ Gmail ULTRA/PRO/FREE và bảng Việc mới kéo giãn.' },
            { name: 'ipc-qa', nickId: 'codex-default', model: 'gpt-5.3-codex', mission: 'Kiểm thử cô lập profile và review diff tự động.' },
          ],
        },
        {
          id: 'task-demo-2', title: 'Đồng bộ Con trỏ Agent Live xuyên thấu', project: demoProjDir,
          goal: 'Hiển thị con trỏ đa sắc báo tiến độ từng worker theo thời gian thực.',
          codexReview: true, status: 'running', chatMode: 'new', conversationId: null, createdAt: nowIso, updatedAt: nowIso,
          agents: [{ name: 'overlay-ui', nickId: 'ag-default', model: 'gemini-4-neon-high', mission: 'Tối ưu chuyển động mượt 60fps và chống chiếm chuột.' }],
        },
        {
          id: 'task-demo-3', title: 'Ổn định chuột 3D Agent Office & Việt hoá GenZ', project: demoProjDir,
          goal: 'Khóa lỗi trượt/quay camera 3D và chuẩn hoá câu chữ ít icon.',
          codexReview: true, status: 'done', chatMode: 'new', conversationId: null, createdAt: nowIso, updatedAt: nowIso,
          agents: [{ name: 'office-guard', nickId: 'ag-default', model: 'gemini-4-carbon-high', mission: 'Chặn xung đột pointerLock và kẹp biên radian.' }],
        },
      ],
    }, null, 2),
    'utf8'
  );
  process.env.AGY_TEAM_DATA = demoDataDir;
  if (!process.env.AGY_BRAIN_ROOT) {
    const demoBrainDir = path.join(demoDataDir, 'demo-brain');
    const swarmConvDir = path.join(demoBrainDir, 'conv-demo-swarm', '.system_generated', 'swarm');
    const swarmLogsDir = path.join(demoBrainDir, 'conv-demo-swarm', '.system_generated', 'logs');
    const w1LogsDir = path.join(demoBrainDir, 'conv-demo-w1', '.system_generated', 'logs');
    const w2LogsDir = path.join(demoBrainDir, 'conv-demo-w2', '.system_generated', 'logs');
    fs.mkdirSync(swarmConvDir, { recursive: true });
    fs.mkdirSync(swarmLogsDir, { recursive: true });
    fs.mkdirSync(w1LogsDir, { recursive: true });
    fs.mkdirSync(w2LogsDir, { recursive: true });
    fs.writeFileSync(path.join(swarmConvDir, 'swarm.json'), JSON.stringify({ created_at: nowIso }), 'utf8');
    fs.writeFileSync(
      path.join(swarmConvDir, 'members.json'),
      JSON.stringify({
        title: 'AGY Office 3D Live Sync',
        members: {
          coordinator: { role: 'coordinator', model: 'gemini-4-hydrogen-high', phase: 'RUNNING', wake_mode: 'working' },
          'gemini-1': { role: 'worker', conversation_id: 'conv-demo-w1', applied_model: 'gemini-4-carbon-high', phase: 'RUNNING', wake_mode: 'working' },
          'claude-2': { role: 'worker', conversation_id: 'conv-demo-w2', applied_model: 'claude-opus-5.5-high', phase: 'RUNNING', wake_mode: 'working' },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(swarmConvDir, 'board.jsonl'),
      [
        JSON.stringify({ seq: 1, agent: 'coordinator', text: 'Điều phối team đồng bộ 3D Office', time: nowIso }),
        JSON.stringify({ seq: 2, agent: 'gemini-1', text: 'Đang build live agent bridge cho bàn làm việc 3D', time: nowIso }),
        JSON.stringify({ seq: 3, agent: 'claude-2', text: 'Đang kiểm tra preload & trạng thái nhân vật', time: nowIso }),
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(w1LogsDir, 'transcript.jsonl'),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 3,
        model: 'gemini-4-carbon-high',
        thought: 'Cập nhật luồng đồng bộ agent đang chạy vào phòng 3D',
        tool_calls: [{ name: 'edit_file', args: { Path: 'src/providers/office-bridge.js' } }],
      }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(w2LogsDir, 'transcript.jsonl'),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 4,
        model: 'claude-opus-5.5-high',
        thought: 'Đọc cấu trúc store của Agent Office 3D',
        tool_calls: [{ name: 'read_file', args: { Path: 'src/office-preload.js' } }],
      }) + '\n',
      'utf8'
    );
    process.env.AGY_BRAIN_ROOT = demoBrainDir;
  }
}
initSelftestEnv();

const store = require('./lib/store');
const office = require('./lib/office');
const officePreload = require('./office-preload');
const { createOverlayController } = require('./lib/overlay');
const lsDaemonRegistry = require('./providers/ls-daemon-registry');
const planner = require('./orchestrator/execution-planner');
const multiDispatch = require('./orchestrator/multi-dispatch');
const { createSessionWatcher } = require('./orchestrator/session-watcher');
const { isTrustedIpcEvent, registerIpc: registerAllIpc } = require('./ipc/register-ipc');
const { createOfficeBridge } = require('./providers/office-bridge');

let cockpitWsMod = null;
try {
  cockpitWsMod = require('./providers/cockpit-ws-client');
} catch {
  cockpitWsMod = null;
}

let mainWin = null;
let officeView = null;
let autoLoginInFlight = false;
let lastClipboardWrite = '';
let disposeIpcListeners = null;
let cockpitWsClient = null;
let sessionWatcher = null;
let officeBridge = null;
const devWatchers = [];

const liveOverlay = createOverlayController({
  getWatchDirs: () => {
    const dirs = store.loadTasks().map((t) => (t && typeof t.project === 'string' ? t.project : '')).filter(Boolean);
    if (DEV_MODE) dirs.push(path.join(__dirname));
    return dirs;
  },
  onStateChange: (st) => {
    if (mainWin && !mainWin.isDestroyed() && mainWin.webContents && !mainWin.webContents.isDestroyed()) {
      mainWin.webContents.send('overlay:changed', st);
    }
  },
});

const LEGACY_NICK_PURGE_RE = /^(?:bddevlab|bdvdevlab|gpt-5812f5|chatgpt1|nick chatgpt 1|nick api \(byom\))$/i;
const LEGACY_SUBSTR_PURGE_RE = /bddevlab|bdvdevlab|gpt-5812f5/i;

function purgeLegacyByomDataOnDisk() {
  try {
    if (store.FILES && store.FILES.nicks && fs.existsSync(store.FILES.nicks)) {
      const raw = JSON.parse(fs.readFileSync(store.FILES.nicks, 'utf8'));
      const list = Array.isArray(raw) ? raw : Array.isArray(raw && raw.nicks) ? raw.nicks : null;
      if (list) {
        let dirty = false;
        const cleaned = [];
        for (const item of list) {
          if (!item || typeof item !== 'object') { dirty = true; continue; }
          const idStr = String(item.id || '').trim();
          const labelStr = String(item.label || '').trim();
          const authMode = String(item.authMode || '').trim();
          if (authMode === 'byom-api' || authMode === 'byom-chatgpt' || LEGACY_NICK_PURGE_RE.test(idStr) || LEGACY_NICK_PURGE_RE.test(labelStr) || LEGACY_SUBSTR_PURGE_RE.test(idStr) || LEGACY_SUBSTR_PURGE_RE.test(labelStr)) {
            dirty = true; continue;
          }
          if (Array.isArray(item.modelIds)) {
            const nextModels = item.modelIds.filter((m) => !String(m || '').toLowerCase().startsWith('byom/'));
            if (nextModels.length !== item.modelIds.length) { dirty = true; cleaned.push({ ...item, modelIds: nextModels }); continue; }
          }
          cleaned.push(item);
        }
        if (dirty) store.writeJson(store.FILES.nicks, { version: 1, nicks: cleaned });
      }
    }
  } catch { /* ignore */ }
  try {
    if (store.FILES && store.FILES.models && fs.existsSync(store.FILES.models)) {
      const rawM = JSON.parse(fs.readFileSync(store.FILES.models, 'utf8'));
      if (rawM && Array.isArray(rawM.models)) {
        const cleaned = rawM.models.filter((m) => {
          if (!m || typeof m !== 'object') return false;
          const id = String(m.id || ''), name = String(m.displayName || '');
          return !id.toLowerCase().startsWith('byom/') && !/bddevlab|bdvdevlab/i.test(id) && !/bddevlab|bdvdevlab/i.test(name);
        });
        if (cleaned.length !== rawM.models.length) store.writeJson(store.FILES.models, { ...rawM, models: cleaned });
      }
    }
  } catch { /* ignore */ }
}

const isOfficeOrigin = (urlStr) => { try { return new URL(urlStr).origin === new URL(office.URL).origin; } catch { return false; } };
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const loadSettings = () => { try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; } };
function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf8');
  return s;
}
const officeFloor = () => { const f = loadSettings().officeFloor; return f && fs.existsSync(f) ? f : office.DEFAULT_FLOOR; };
const officeMouseMode = () => (loadSettings().officeMouseMode === 'fps' ? 'fps' : 'drag');
const officeLowLag = () => { const s = loadSettings(); return s.officeLowLag !== undefined ? Boolean(s.officeLowLag) : true; };

function resetOfficeViewInput(exitLock = true, clearKeys = true) {
  if (!officeView || !officeView.webContents || officeView.webContents.isDestroyed?.()) return;
  if (!isOfficeOrigin(officeView.webContents.getURL())) return;
  officeView.webContents.executeJavaScript(`window.__agyResetOfficeInput && window.__agyResetOfficeInput({ exitLock: ${Boolean(exitLock)}, clearKeys: ${Boolean(clearKeys)} });`).catch(() => {});
}

function ensureOfficeView() {
  if (officeView) return officeView;
  officeView = new WebContentsView({
    webPreferences: {
      partition: 'persist:agent-office',
      preload: path.join(__dirname, 'office-preload.js'),
      additionalArguments: [`--agy-office-mouse=${officeMouseMode()}`, `--agy-office-lowlag=${officeLowLag() ? '1' : '0'}`],
      backgroundThrottling: true, contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  officeView.setBackgroundColor('#0e0f12');
  officeView.webContents.setBackgroundThrottling?.(true);
  officeView.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  officeView.webContents.on('will-navigate', (e, navUrl) => {
    if (!isOfficeOrigin(navUrl)) { e.preventDefault(); if (/^https?:\/\//.test(navUrl)) shell.openExternal(navUrl); }
  });
  officeView.webContents.on('dom-ready', () => {
    if (!officeView || !officeView.webContents || !isOfficeOrigin(officeView.webContents.getURL())) return;
    const isAttached = Boolean(mainWin && !mainWin.isDestroyed() && mainWin.contentView.children.includes(officeView));
    const script = officePreload.buildOfficeInputBootstrapScript({ mouseMode: officeMouseMode(), lowLag: officeLowLag(), paused: !isAttached });
    officeView.webContents.executeJavaScript(script).catch(() => {});
  });
  officeView.webContents.on('did-finish-load', () => {
    Promise.resolve(autoLogin()).finally(() => {
      if (officeBridge && typeof officeBridge.syncNow === 'function') officeBridge.syncNow();
    });
  });
  return officeView;
}

function extractSetCookies(headers) {
  if (!headers) return [];
  let rawList = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  if (!rawList.length && typeof headers.get === 'function' && headers.get('set-cookie')) rawList = [headers.get('set-cookie')];
  if (!rawList.length && typeof headers === 'object') {
    const plain = headers['set-cookie'] || headers['Set-Cookie'];
    rawList = Array.isArray(plain) ? plain : typeof plain === 'string' && plain ? [plain] : [];
  }
  const cookies = [];
  for (const raw of rawList) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const parts = raw.split(';').map((p) => p.trim());
    const eq = parts[0].indexOf('=');
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq).trim(), value = parts[0].slice(eq + 1).trim();
    if (!name || /[\s\x00-\x1f]/.test(name)) continue;
    const pMatch = parts.slice(1).find((p) => /^path=(.+)$/i.test(p));
    const cookiePath = pMatch && pMatch.slice(5).trim().startsWith('/') ? pMatch.slice(5).trim() : '/';
    cookies.push({ name, value, path: cookiePath });
  }
  return cookies;
}

async function autoLogin() {
  if (!officeView || autoLoginInFlight) return;
  const targetFloor = officeFloor();
  if (typeof office.canAutoLoginFloor === 'function' && !office.canAutoLoginFloor(targetFloor)) return;
  const wc = officeView.webContents;
  if (!wc || wc.isDestroyed?.() || !isOfficeOrigin(wc.getURL())) return;
  autoLoginInFlight = true;
  try {
    if (!(await office.isUp())) return;
    if (wc.session && wc.session.cookies && typeof wc.session.cookies.get === 'function') {
      const existing = await wc.session.cookies.get({ url: office.URL }).catch(() => []);
      if (Array.isArray(existing) && existing.length > 0) {
        const me = await fetch(`${office.URL}/api/whoami`, {
          method: 'GET', redirect: 'error', headers: { cookie: existing.map((c) => `${c.name}=${c.value}`).join('; ') }, signal: AbortSignal.timeout(1500),
        }).then((r) => r.ok).catch(() => false);
        if (me) return;
      }
    }
    const pw = office.readPassword(targetFloor);
    if (!pw) return;
    const loginRes = await fetch(`${office.URL}/api/login`, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }), signal: AbortSignal.timeout(3000),
    });
    if (!loginRes.ok) return;
    const cookies = extractSetCookies(loginRes.headers);
    if (!cookies.length || !wc.session || !wc.session.cookies || typeof wc.session.cookies.set !== 'function') return;
    for (const c of cookies) await wc.session.cookies.set({ url: office.URL, name: c.name, value: c.value, httpOnly: true, path: c.path || '/' });
    if (!officeView || wc.isDestroyed?.() || !isOfficeOrigin(wc.getURL())) return;
    wc.loadURL(office.URL);
  } catch { /* leave sign-in page */ } finally { autoLoginInFlight = false; }
}

function showOffice(bounds) {
  if (!mainWin || mainWin.isDestroyed() || !bounds || typeof bounds !== 'object') return false;
  const x = Math.round(Number(bounds.x) || 0), y = Math.round(Number(bounds.y) || 0);
  const width = Math.max(0, Math.round(Number(bounds.width) || 0)), height = Math.max(0, Math.round(Number(bounds.height) || 0));
  if (width <= 0 || height <= 0) return false;
  const v = ensureOfficeView();
  const wasAttached = mainWin.contentView.children.includes(v);
  if (!wasAttached) mainWin.contentView.addChildView(v);
  v.setBounds({ x, y, width, height });
  if (!wasAttached) resetOfficeViewInput(false, false);
  const cur = v.webContents.getURL();
  if (!cur || !isOfficeOrigin(cur)) v.webContents.loadURL(office.URL);
  else if (!v.webContents.isDestroyed?.()) {
    v.webContents.executeJavaScript(`window.__agySetOfficeLowLag && window.__agySetOfficeLowLag(${JSON.stringify(officeLowLag())}); window.__agySetOfficePaused && window.__agySetOfficePaused(false);`).catch(() => {});
  }
  if (officeBridge && typeof officeBridge.syncNow === 'function') officeBridge.syncNow();
  return true;
}

function hideOffice() {
  resetOfficeViewInput(true);
  if (officeView && officeView.webContents && !officeView.webContents.isDestroyed?.() && isOfficeOrigin(officeView.webContents.getURL())) {
    officeView.webContents.executeJavaScript('window.__agySetOfficePaused && window.__agySetOfficePaused(true)').catch(() => {});
  }
  if (officeView && mainWin && !mainWin.isDestroyed() && mainWin.contentView.children.includes(officeView)) {
    mainWin.contentView.removeChildView(officeView);
  }
  return true;
}

function registerIpc() {
  if (disposeIpcListeners) { disposeIpcListeners(); disposeIpcListeners = null; }
  disposeIpcListeners = registerAllIpc({
    electron: require('electron'), ipcMain, dialog, clipboard, shell,
    getMainWin: () => mainWin, getOfficeView: () => officeView,
    liveOverlay, cockpitWsClient, sessionWatcher, officeBridge,
    loadSettings, saveSettings, officeFloor, officeMouseMode, officeLowLag,
    isOfficeOrigin, showOffice, hideOffice,
    onClipboardWrite: (str) => { lastClipboardWrite = str; },
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 960, minHeight: 600, show: true,
    ...(SELFTEST ? { width: 1360, height: 860, x: 40, y: 40, skipTaskbar: true } : {}),
    backgroundColor: '#0e0f12', title: 'AGY Team Console', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('blur', () => resetOfficeViewInput(false, true));
  win.on('resize', () => resetOfficeViewInput(false, false));
  win.on('closed', () => { if (mainWin === win) mainWin = null; });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (SELFTEST) win.setAlwaysOnTop(true, 'pop-up-menu');
  mainWin = win;
  return win;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function runSelftest(win) {
  const outDir = process.env.AGY_TEAM_SELFTEST_OUT || path.join(app.getPath('temp'), 'agy-team-selftest');
  const result = { startedAt: new Date().toISOString(), shots: [], console: [] };
  win.webContents.on('console-message', (...args) => {
    const e = args[0] && typeof args[0] === 'object' && 'message' in args[0] ? args[0] : { level: args[1], message: args[2], lineNumber: args[3], sourceId: args[4] };
    result.console.push(`[${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    for (let i = 0; i < 40 && !(await win.webContents.executeJavaScript('Boolean(window.__agyInitReady)').catch(() => false)); i++) await delay(300);
    fs.mkdirSync(outDir, { recursive: true });
    const steps = [
      ['board', 'window.__ui.setTheme("midnight","blue"); window.__ui.view("board")', 1200],
      ['task', 'window.__ui.openFirstTask(); if (window.__ui.setDrawerSize) window.__ui.setDrawerSize(760, 680)', 1200],
      ['task-resized', 'if (window.__ui && window.__ui.setDrawerSize) window.__ui.setDrawerSize(1220, 780); const agGrid = document.getElementById("d-agents"); if (agGrid) agGrid.scrollIntoView({ block: "center" })', 1200],
      ['accounts', 'window.__ui.view("accounts"); window.scrollTo(0, 0)', 1500],
      ['theme', 'window.__ui.view("board"); window.__ui.setTheme("forest","violet"); window.__ui.openThemePicker(true)', 1000],
      ['office', 'window.__ui.openThemePicker(false); window.__ui.setTheme("midnight","blue"); window.__ui.view("office")', 2500],
    ];
    for (const [name, js, wait] of steps) {
      if (name === 'office') {
        if (!(await office.isUp())) {
          try { await office.start(officeFloor(), 'codex'); result.officeStartedBySelftest = true; } catch (e) { result.console.push(`office start failed: ${e.message}`); }
        }
        win.setPosition(40, 40);
      }
      result.console.push(`${name}: ${await win.webContents.executeJavaScript(`try { ${js}; 'ok' } catch (e) { 'ERR ' + e.message }`)}`);
      await delay(wait);
      if (name === 'office' && officeView && mainWin.contentView.children.includes(officeView)) {
        for (let attempt = 0; attempt < 25; attempt++) {
          if (officeBridge && typeof officeBridge.syncNow === 'function') officeBridge.syncNow();
          const ready = await officeView.webContents
            .executeJavaScript('Boolean(window.__office && window.__office.store && window.__office.store.floor && window.__office.workerViews && window.__office.workerViews.size >= 3)')
            .catch(() => false);
          if (ready) break;
          await delay(400);
        }
        await delay(800);
        await officeView.webContents.executeJavaScript('new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)))').catch(() => {});
      }
      await win.webContents.executeJavaScript('new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)))').catch(() => {});
      const img = await win.webContents.capturePage().catch((e) => { result.console.push(`capture ${name} failed: ${e.message}`); return null; });
      if (!img) continue;
      const file = path.join(outDir, `${result.shots.length + 1}-${name}.png`);
      fs.writeFileSync(file, img.toPNG());
      result.shots.push(file);
      if (name === 'office' && officeView && mainWin.contentView.children.includes(officeView)) {
        result.officeBounds = officeView.getBounds();
        result.officeUrl = officeView.webContents.getURL();
        result.officeSignedIn = await officeView.webContents.executeJavaScript("fetch('/api/whoami').then(r => r.ok).catch(() => false)");
        result.officeInputGuardInstalled = await officeView.webContents.executeJavaScript('Boolean(window.__agyOfficeInputGuardInstalled)').catch(() => false);
        result.officeLowLag = await officeView.webContents.executeJavaScript('Boolean(window.__agyOfficeInputGuardApi && window.__agyOfficeInputGuardApi.getLowLag())').catch(() => false);
        result.officeSyncedAgents = await officeView.webContents.executeJavaScript('window.__agyOfficeInputGuardApi ? window.__agyOfficeInputGuardApi.getSyncedAgentCount() : 0').catch(() => 0);
        result.officeWorkerViewsCount = await officeView.webContents.executeJavaScript('window.__office && window.__office.workerViews ? window.__office.workerViews.size : 0').catch(() => 0);
        const inner = await officeView.webContents.capturePage().catch(() => null);
        if (inner) { const innerFile = path.join(outDir, `${result.shots.length}-office-view.png`); fs.writeFileSync(innerFile, inner.toPNG()); result.shots.push(innerFile); }
      }
    }
    result.tasks = store.loadTasks().length;
    if (process.env.AGY_TEAM_E2E === '1') {
      const prevClip = String(clipboard.readText() || '');
      try {
        const e2eJson = await win.webContents.executeJavaScript(`(async () => {
          window.__ui.view('accounts'); await new Promise(r => setTimeout(r, 250));
          const cockpitCardsCount = document.querySelectorAll('.ck-card').length;
          window.__ui.view('board'); document.getElementById('btn-new').click(); await new Promise(r => setTimeout(r, 150));
          const measureTile = () => {
            const tile = document.querySelector('#d-agents .agent') || document.querySelector('.agent'), drawer = document.getElementById('drawer');
            const tr = tile ? tile.getBoundingClientRect() : null, dr = drawer ? drawer.getBoundingClientRect() : null;
            return { drawerWidth: dr ? Math.round(dr.width) : 0, drawerHeight: dr ? Math.round(dr.height) : 0, tileWidth: tr ? Math.round(tr.width) : 0, tileHeight: tr ? Math.round(tr.height) : 0, isSquare: Boolean(tr && tr.width > 0 && Math.abs(tr.width - tr.height) <= 4) };
          };
          if (window.__ui && typeof window.__ui.setDrawerSize === 'function') { window.__ui.setDrawerSize(680, 580); await new Promise(r => setTimeout(r, 100)); }
          const before = measureTile();
          let medium = null; if (window.__ui && typeof window.__ui.setDrawerSize === 'function') { window.__ui.setDrawerSize(760, 640); await new Promise(r => setTimeout(r, 100)); medium = measureTile(); }
          let setDrawerResult = null; if (window.__ui && typeof window.__ui.setDrawerSize === 'function') { setDrawerResult = window.__ui.setDrawerSize(1120, 740); await new Promise(r => setTimeout(r, 100)); }
          const after = measureTile();
          const squareTileInfo = { before, medium, after, setDrawerResult, drawerExpanded: after.drawerWidth > before.drawerWidth, tileAdapted: after.tileWidth !== before.tileWidth || Boolean(medium && medium.tileWidth > before.tileWidth), isSquareBefore: before.isSquare, isSquareAfter: after.isSquare };
          const defaultProj = String((document.getElementById('d-project') && document.getElementById('d-project').value) || '');
          const promptReturned = String((await window.__ui.copyCurrentPrompt()) || '');
          const copyBtnText = String((document.getElementById('d-copy') && document.getElementById('d-copy').textContent) || '');
          document.getElementById('btn-lang').click(); const langAfter = String((document.getElementById('btn-lang') && document.getElementById('btn-lang').textContent) || ''); document.getElementById('btn-lang').click();
          document.getElementById('office-mouse-btn').click(); await new Promise(r => setTimeout(r, 250)); const mouseLabelAfter = String((document.getElementById('office-mouse-btn') && document.getElementById('office-mouse-btn').textContent) || ''); document.getElementById('office-mouse-btn').click(); await new Promise(r => setTimeout(r, 150));
          return { defaultProj, promptReturned, copyBtnText, langAfter, mouseLabelAfter, cockpitCardsCount, squareTileInfo };
        })()`);
        const rawClip = String(clipboard.readText() || '');
        const copiedText = (rawClip.includes('/swarm') ? rawClip : '') || (lastClipboardWrite.includes('/swarm') ? lastClipboardWrite : '') || String(e2eJson.promptReturned || '') || rawClip;
        result.e2e = { ...e2eJson, promptReturned: undefined, defaultProjIsAgConvs: String(e2eJson.defaultProj || '').includes('conversations'), clipboardHasSwarm: copiedText.includes('/swarm') && copiedText.includes('AGY_EXECUTION_MANIFEST'), copiedLength: copiedText.length };
      } finally { if (prevClip) clipboard.writeText(prevClip); else clipboard.clear(); }
    }
    const m = store.loadModels();
    result.models = m.models.length;
    result.availableModels = store.availableModels(m.models, { gptConnected: await multiDispatch.resolveGptConnectedFlag() }).length;
    result.lsAvailable = lsDaemonRegistry.getLsInfo().available;
    const officeActiveCheck = !result.officeStartedBySelftest || (Number(result.officeWorkerViewsCount) >= 3);
    result.ok = officeActiveCheck && !result.console.some((l) => l.startsWith('[error]') || l.startsWith('[3]') || l.includes(': ERR'));
  } catch (e) { result.ok = false; result.error = e.stack || e.message; }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'selftest.json'), JSON.stringify(result, null, 2), 'utf8');
  office.stop();
  app.exit(result.ok ? 0 : 1);
}

function startDevLiveReload() {
  if (!DEV_MODE) return;
  let debounce = null;
  for (const dir of [path.join(__dirname, 'renderer'), path.join(__dirname, 'overlay')]) {
    if (!fs.existsSync(dir)) continue;
    try {
      devWatchers.push(fs.watch(dir, { recursive: true }, (_e, fn) => {
        if (!fn || String(fn).endsWith('.tmp')) return;
        clearTimeout(debounce);
        debounce = setTimeout(() => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.reloadIgnoringCache(); liveOverlay.reload(); }, 160);
      }));
    } catch { /* ignore */ }
  }
}

function stopBackgroundServices() {
  while (devWatchers.length) { try { devWatchers.pop().close(); } catch { /* ignore */ } }
  if (sessionWatcher && typeof sessionWatcher.stop === 'function') sessionWatcher.stop();
  if (officeBridge && typeof officeBridge.stop === 'function') officeBridge.stop();
  if (cockpitWsClient && typeof cockpitWsClient.close === 'function') cockpitWsClient.close();
  if (disposeIpcListeners) { disposeIpcListeners(); disposeIpcListeners = null; }
  liveOverlay.stop();
  office.stop();
}

if (app && typeof app.whenReady === 'function') {
  app.whenReady().then(() => {
    if (SELFTEST && !process.env.AGY_SELFTEST_REAL_ACCOUNTS) process.env.AGY_SELFTEST_DEMO_ACCOUNTS = '1';
    else if (!SELFTEST) purgeLegacyByomDataOnDisk();

    if (cockpitWsMod && typeof cockpitWsMod.PersistentCockpitWsClient === 'function' && !SELFTEST) {
      cockpitWsClient = new cockpitWsMod.PersistentCockpitWsClient();
      if (typeof cockpitWsClient.on === 'function') cockpitWsClient.on('error', () => {});
      if (typeof cockpitWsClient.connect === 'function') {
        Promise.resolve(cockpitWsClient.connect()).catch(() => {});
      }
    }
    officeBridge = createOfficeBridge({
      store,
      getOfficeView: () => officeView,
      isOfficeOrigin,
      onSync: (summary) => {
        if (mainWin && !mainWin.isDestroyed() && mainWin.webContents && !mainWin.webContents.isDestroyed()) {
          mainWin.webContents.send('state:event', { type: 'office:agents', payload: summary });
        }
      },
    });
    sessionWatcher = createSessionWatcher({
      onEvent: (evt) => {
        if (mainWin && !mainWin.isDestroyed() && mainWin.webContents && !mainWin.webContents.isDestroyed()) {
          mainWin.webContents.send('state:event', evt);
        }
        if (officeBridge && typeof officeBridge.syncNow === 'function') officeBridge.syncNow();
      },
    });
    registerIpc();
    officeBridge.start();
    const win = createWindow();
    if (SELFTEST) {
      runSelftest(win);
    } else {
      startDevLiveReload();
      sessionWatcher.start();
      if (loadSettings().liveOverlayEnabled) liveOverlay.start();
    }
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('before-quit', stopBackgroundServices);
  app.on('window-all-closed', () => { stopBackgroundServices(); if (process.platform !== 'darwin') app.quit(); });
}

module.exports = {
  isOfficeOrigin,
  isTrustedIpcEvent,
  purgeLegacyByomDataOnDisk,
  resolveAgWindowPlan: planner.planTaskAgExecution,
  shouldPushTaskToPrimaryChat: planner.shouldPushTaskToPrimaryChat,
  pickPrimarySwarmModel: planner.pickPrimarySwarmModel,
  autoSwitchCockpitNickForTask: multiDispatch.autoSwitchCockpitNickForTask,
  dispatchChatCore: multiDispatch.dispatchChatCore,
  registerIpc,
  createWindow,
  ensureOfficeView,
  autoLogin,
};
