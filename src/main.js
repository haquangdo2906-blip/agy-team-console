'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, clipboard, shell } = require('electron');

const SELFTEST = process.argv.includes('--selftest');
const DEV_MODE = process.argv.includes('--dev') && !SELFTEST;
if (SELFTEST) {
  if (!process.env.AGY_SELFTEST_REAL_ACCOUNTS) {
    process.env.AGY_SELFTEST_DEMO_ACCOUNTS = '1';
  }
  if (app && typeof app.setPath === 'function') {
    const selftestUd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-selftest-ud-'));
    app.setPath('userData', selftestUd);
  }
  if (app && app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
    app.commandLine.appendSwitch('disable-renderer-backgrounding');
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  }
  if (!process.env.AGY_TEAM_DATA) {
    const demoDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-selftest-data-'));
    const demoProjDir = path.join(demoDataDir, 'demo-project');
    fs.mkdirSync(demoProjDir, { recursive: true });
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      path.join(demoDataDir, 'models.json'),
      JSON.stringify(
        {
          capturedAt: nowIso,
          models: [
            { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', quotaRemaining: '82%', weeklyRemaining: '89%' },
            { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', quotaRemaining: '82%', weeklyRemaining: '89%' },
            { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', quotaRemaining: '82%', weeklyRemaining: '89%' },
            { id: 'claude-opus-5.5-high', displayName: 'Claude Opus 5.5 (High)', quotaRemaining: null, weeklyRemaining: '0%' },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    const crypto = require('node:crypto');
    const betaId = `ag-ck-${crypto.createHash('sha256').update('demo-ag-beta').digest('hex').slice(0, 16)}`;
    fs.writeFileSync(
      path.join(demoDataDir, 'tasks.json'),
      JSON.stringify(
        {
          tasks: [
            {
              id: 'task-demo-1',
              title: 'Nâng cấp Tổng quan Cockpit & Ô Agent vuông',
              project: demoProjDir,
              goal: 'Chia 3 agent chạy song song trên 3 nick sẵn sàng và kiểm tra bằng Codex.',
              codexReview: true,
              status: 'todo',
              chatMode: 'new',
              conversationId: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              agents: [
                { name: 'cockpit-backend', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Đọc SQLite chỉ-đọc và dựng lưới quota 2x2 chuẩn Cockpit.' },
                { name: 'cockpit-ui', nickId: betaId, model: 'gemini-4-carbon-high', mission: 'Thiết kế thẻ Gmail ULTRA/PRO/FREE và bảng Việc mới kéo giãn.' },
                { name: 'ipc-qa', nickId: 'codex-default', model: 'gpt-5.3-codex', mission: 'Kiểm thử cô lập profile và review diff tự động.' },
              ],
            },
            {
              id: 'task-demo-2',
              title: 'Đồng bộ Con trỏ Agent Live xuyên thấu',
              project: demoProjDir,
              goal: 'Hiển thị con trỏ đa sắc báo tiến độ từng worker theo thời gian thực.',
              codexReview: true,
              status: 'running',
              chatMode: 'new',
              conversationId: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              agents: [
                { name: 'overlay-ui', nickId: 'ag-default', model: 'gemini-4-neon-high', mission: 'Tối ưu chuyển động mượt 60fps và chống chiếm chuột.' },
              ],
            },
            {
              id: 'task-demo-3',
              title: 'Ổn định chuột 3D Agent Office & Việt hoá GenZ',
              project: demoProjDir,
              goal: 'Khóa lỗi trượt/quay camera 3D và chuẩn hoá câu chữ ít icon.',
              codexReview: true,
              status: 'done',
              chatMode: 'new',
              conversationId: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              agents: [
                { name: 'office-guard', nickId: 'ag-default', model: 'gemini-4-carbon-high', mission: 'Chặn xung đột pointerLock và kẹp biên radian.' },
              ],
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    process.env.AGY_TEAM_DATA = demoDataDir;
  }
}

const status = require('./lib/status');
const store = require('./lib/store');
const prompt = require('./lib/prompt');
const swarm = require('./lib/swarm');
const ag = require('./lib/antigravity');
const accounts = require('./lib/accounts');
const office = require('./lib/office');
const officePreload = require('./office-preload');
const { createOverlayController } = require('./lib/overlay');

let cockpit = null;
try {
  cockpit = require('./lib/cockpit');
} catch {
  cockpit = null;
}

let mainWin = null;
let officeView = null;
let autoLoginInFlight = false;
let lastClipboardWrite = '';
const devWatchers = [];
const liveOverlay = createOverlayController({
  getWatchDirs: () => {
    const dirs = store
      .loadTasks()
      .map((t) => (t && typeof t.project === 'string' ? t.project : ''))
      .filter(Boolean);
    if (DEV_MODE) dirs.push(path.join(__dirname));
    return dirs;
  },
  onStateChange: (st) => {
    if (mainWin && !mainWin.isDestroyed() && mainWin.webContents && !mainWin.webContents.isDestroyed()) {
      mainWin.webContents.send('overlay:changed', st);
    }
  },
});
const activePoolLocks = new Map();
let poolMutexChain = Promise.resolve();

function withPoolLock(fn) {
  const run = () => Promise.resolve().then(fn);
  const next = poolMutexChain.then(run, run);
  poolMutexChain = next.catch(() => {});
  return next;
}

const LEGACY_NICK_PURGE_RE = /^(?:bddevlab|bdvdevlab|gpt-5812f5|chatgpt1|nick chatgpt 1|nick api \(byom\))$/i;
const LEGACY_SUBSTR_PURGE_RE = /bddevlab|bdvdevlab|gpt-5812f5/i;

function purgeLegacyByomDataOnDisk() {
  try {
    if (store.FILES && store.FILES.nicks && fs.existsSync(store.FILES.nicks)) {
      const rawNicksJson = JSON.parse(fs.readFileSync(store.FILES.nicks, 'utf8'));
      const rawList = Array.isArray(rawNicksJson)
        ? rawNicksJson
        : Array.isArray(rawNicksJson && rawNicksJson.nicks)
        ? rawNicksJson.nicks
        : null;
      if (rawList) {
        let dirtyNicks = false;
        const cleanedNicks = [];
        for (const item of rawList) {
          if (!item || typeof item !== 'object') {
            dirtyNicks = true;
            continue;
          }
          const idStr = String(item.id || '').trim();
          const labelStr = String(item.label || '').trim();
          const authMode = String(item.authMode || '').trim();
          if (
            authMode === 'byom-api' ||
            authMode === 'byom-chatgpt' ||
            LEGACY_NICK_PURGE_RE.test(idStr) ||
            LEGACY_NICK_PURGE_RE.test(labelStr) ||
            LEGACY_SUBSTR_PURGE_RE.test(idStr) ||
            LEGACY_SUBSTR_PURGE_RE.test(labelStr)
          ) {
            dirtyNicks = true;
            continue;
          }
          if (Array.isArray(item.modelIds)) {
            const nextModels = item.modelIds.filter((m) => !String(m || '').toLowerCase().startsWith('byom/'));
            if (nextModels.length !== item.modelIds.length) {
              dirtyNicks = true;
              cleanedNicks.push({ ...item, modelIds: nextModels });
              continue;
            }
          }
          cleanedNicks.push(item);
        }
        if (dirtyNicks) {
          store.writeJson(store.FILES.nicks, { version: 1, nicks: cleanedNicks });
        }
      }
    }
  } catch {
    // Ignore malformed nicks.json on startup cleanup
  }

  try {
    if (store.FILES && store.FILES.models && fs.existsSync(store.FILES.models)) {
      const rawModelsJson = JSON.parse(fs.readFileSync(store.FILES.models, 'utf8'));
      if (rawModelsJson && Array.isArray(rawModelsJson.models)) {
        const cleanedModels = rawModelsJson.models.filter((m) => {
          if (!m || typeof m !== 'object') return false;
          const id = String(m.id || '');
          const name = String(m.displayName || '');
          if (id.toLowerCase().startsWith('byom/')) return false;
          if (/bddevlab|bdvdevlab/i.test(id) || /bddevlab|bdvdevlab/i.test(name)) return false;
          return true;
        });
        if (cleanedModels.length !== rawModelsJson.models.length) {
          store.writeJson(store.FILES.models, { ...rawModelsJson, models: cleanedModels });
        }
      }
    }
  } catch {
    // Ignore malformed models.json on startup cleanup
  }
}

const RENDERER_INDEX_PATH = path.join(__dirname, 'renderer', 'index.html');
function normalizeRealPath(p) {
  let resolved;
  try {
    resolved = fs.realpathSync(p);
  } catch {
    resolved = path.resolve(p);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
const EXPECTED_RENDERER_PATH = normalizeRealPath(RENDERER_INDEX_PATH);

function isOfficeOrigin(urlStr) {
  try {
    return new URL(urlStr).origin === new URL(office.URL).origin;
  } catch {
    return false;
  }
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}
function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}
function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf8');
  return s;
}
function officeFloor() {
  const f = loadSettings().officeFloor;
  return f && fs.existsSync(f) ? f : office.DEFAULT_FLOOR;
}
function officeMouseMode() {
  return loadSettings().officeMouseMode === 'fps' ? 'fps' : 'drag';
}
function officeLowLag() {
  const s = loadSettings();
  return s.officeLowLag !== undefined ? Boolean(s.officeLowLag) : true;
}
function defaultAgConversationsDir() {
  if (fs.existsSync(swarm.DEFAULT_CONVERSATIONS_ROOT)) return swarm.DEFAULT_CONVERSATIONS_ROOT;
  const parent = path.dirname(swarm.DEFAULT_CONVERSATIONS_ROOT);
  if (fs.existsSync(parent)) {
    try {
      fs.mkdirSync(swarm.DEFAULT_CONVERSATIONS_ROOT, { recursive: true });
      return swarm.DEFAULT_CONVERSATIONS_ROOT;
    } catch {
      // fall through
    }
  }
  return os.homedir();
}
function healTaskConversationPath(rawTask) {
  if (!rawTask || typeof rawTask !== 'object') return rawTask;
  const parsed = typeof swarm.extractConvIdFromPath === 'function' ? swarm.extractConvIdFromPath(rawTask.project) : null;
  if (!parsed) return rawTask;
  return {
    ...rawTask,
    project: parsed.dir,
    conversationId: rawTask.conversationId || parsed.convId,
    chatMode: 'existing',
  };
}
function resetOfficeViewInput(exitLock = true, clearKeys = true) {
  if (!officeView || !officeView.webContents) return;
  if (typeof officeView.webContents.isDestroyed === 'function' && officeView.webContents.isDestroyed()) return;
  if (!isOfficeOrigin(officeView.webContents.getURL())) return;
  officeView.webContents
    .executeJavaScript(
      `window.__agyResetOfficeInput && window.__agyResetOfficeInput({ exitLock: ${Boolean(exitLock)}, clearKeys: ${Boolean(clearKeys)} });`
    )
    .catch(() => {});
}

/** Embeds the office as a WebContentsView (the office sends X-Frame-Options: DENY, so no iframe). */
function ensureOfficeView() {
  if (officeView) return officeView;
  const mouseMode = officeMouseMode();
  const lowLag = officeLowLag();
  officeView = new WebContentsView({
    webPreferences: {
      partition: 'persist:agent-office',
      preload: path.join(__dirname, 'office-preload.js'),
      additionalArguments: [`--agy-office-mouse=${mouseMode}`, `--agy-office-lowlag=${lowLag ? '1' : '0'}`],
      backgroundThrottling: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  officeView.setBackgroundColor('#0e0f12');
  if (officeView.webContents && typeof officeView.webContents.setBackgroundThrottling === 'function') {
    officeView.webContents.setBackgroundThrottling(true);
  }
  officeView.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  officeView.webContents.on('will-navigate', (e, navUrl) => {
    if (!isOfficeOrigin(navUrl)) {
      e.preventDefault();
      if (/^https?:\/\//.test(navUrl)) shell.openExternal(navUrl);
    }
  });
  officeView.webContents.on('dom-ready', () => {
    if (!officeView || !officeView.webContents || !isOfficeOrigin(officeView.webContents.getURL())) return;
    const isAttached = Boolean(mainWin && !mainWin.isDestroyed() && mainWin.contentView.children.includes(officeView));
    const script = officePreload.buildOfficeInputBootstrapScript({
      mouseMode: officeMouseMode(),
      lowLag: officeLowLag(),
      paused: !isAttached,
    });
    officeView.webContents.executeJavaScript(script).catch(() => {});
  });
  officeView.webContents.on('did-finish-load', () => autoLogin());
  return officeView;
}

function extractSetCookies(headers) {
  if (!headers) return [];
  let rawList = [];
  if (typeof headers.getSetCookie === 'function') {
    rawList = headers.getSetCookie();
  }
  if ((!rawList || !rawList.length) && typeof headers.get === 'function') {
    const single = headers.get('set-cookie');
    if (single) rawList = [single];
  }
  if ((!rawList || !rawList.length) && typeof headers === 'object') {
    const plain = headers['set-cookie'] || headers['Set-Cookie'];
    if (Array.isArray(plain)) rawList = plain;
    else if (typeof plain === 'string' && plain) rawList = [plain];
  }
  const cookies = [];
  for (const raw of rawList) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const parts = raw.split(';').map((p) => p.trim());
    const eq = parts[0].indexOf('=');
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq).trim();
    const value = parts[0].slice(eq + 1).trim();
    if (!name || /[\s\x00-\x1f]/.test(name)) continue;
    let cookiePath = '/';
    for (let i = 1; i < parts.length; i++) {
      const m = parts[i].match(/^path=(.+)$/i);
      if (m && m[1].trim().startsWith('/')) cookiePath = m[1].trim();
    }
    cookies.push({ name, value, path: cookiePath });
  }
  return cookies;
}

/** On the office's sign-in page, authenticate from main process only when this app started the office for the current floor. */
async function autoLogin() {
  if (!officeView || autoLoginInFlight) return;
  const targetFloor = officeFloor();
  if (typeof office.canAutoLoginFloor === 'function' && !office.canAutoLoginFloor(targetFloor)) return;
  const wc = officeView.webContents;
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
  if (!isOfficeOrigin(wc.getURL())) return;
  autoLoginInFlight = true;
  try {
    if (!(await office.isUp())) return;
    if (typeof office.canAutoLoginFloor === 'function' && !office.canAutoLoginFloor(targetFloor)) return;
    if (!officeView || (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) || !isOfficeOrigin(wc.getURL())) return;
    if (wc.session && wc.session.cookies && typeof wc.session.cookies.get === 'function') {
      const existing = await wc.session.cookies.get({ url: office.URL }).catch(() => []);
      if (Array.isArray(existing) && existing.length > 0) {
        const cookieHeader = existing.map((c) => `${c.name}=${c.value}`).join('; ');
        const me = await fetch(`${office.URL}/api/whoami`, {
          method: 'GET',
          redirect: 'error',
          headers: { cookie: cookieHeader },
          signal: AbortSignal.timeout(1500),
        })
          .then((r) => r.ok)
          .catch(() => false);
        if (me) return;
      }
    }
    if (typeof office.canAutoLoginFloor === 'function' && !office.canAutoLoginFloor(targetFloor)) return;
    const pw = office.readPassword(targetFloor);
    if (!pw) return;
    const loginRes = await fetch(`${office.URL}/api/login`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: pw }),
      signal: AbortSignal.timeout(3000),
    });
    if (!loginRes.ok) return;
    const cookies = extractSetCookies(loginRes.headers);
    if (!cookies.length || !wc.session || !wc.session.cookies || typeof wc.session.cookies.set !== 'function') return;
    for (const c of cookies) {
      await wc.session.cookies.set({
        url: office.URL,
        name: c.name,
        value: c.value,
        httpOnly: true,
        path: c.path || '/',
      });
    }
    if (!officeView || (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) || !isOfficeOrigin(wc.getURL())) return;
    wc.loadURL(office.URL);
  } catch {
    // leave the sign-in page for the user
  } finally {
    autoLoginInFlight = false;
  }
}

function showOffice(bounds) {
  if (!mainWin || mainWin.isDestroyed() || !bounds || typeof bounds !== 'object') return false;
  const x = Math.round(Number(bounds.x) || 0);
  const y = Math.round(Number(bounds.y) || 0);
  const width = Math.max(0, Math.round(Number(bounds.width) || 0));
  const height = Math.max(0, Math.round(Number(bounds.height) || 0));
  if (width <= 0 || height <= 0) return false;
  const v = ensureOfficeView();
  const wasAttached = mainWin.contentView.children.includes(v);
  if (!wasAttached) mainWin.contentView.addChildView(v);
  v.setBounds({ x, y, width, height });
  if (!wasAttached) resetOfficeViewInput(false, false);
  const cur = v.webContents.getURL();
  if (!cur || !isOfficeOrigin(cur)) {
    v.webContents.loadURL(office.URL);
  } else if (!(typeof v.webContents.isDestroyed === 'function' && v.webContents.isDestroyed())) {
    v.webContents
      .executeJavaScript(
        `window.__agySetOfficeLowLag && window.__agySetOfficeLowLag(${JSON.stringify(officeLowLag())}); window.__agySetOfficePaused && window.__agySetOfficePaused(false);`
      )
      .catch(() => {});
  }
  return true;
}

function hideOffice() {
  resetOfficeViewInput(true);
  if (
    officeView &&
    officeView.webContents &&
    !(typeof officeView.webContents.isDestroyed === 'function' && officeView.webContents.isDestroyed()) &&
    isOfficeOrigin(officeView.webContents.getURL())
  ) {
    officeView.webContents
      .executeJavaScript('window.__agySetOfficePaused && window.__agySetOfficePaused(true)')
      .catch(() => {});
  }
  if (officeView && mainWin && !mainWin.isDestroyed() && mainWin.contentView.children.includes(officeView)) {
    mainWin.contentView.removeChildView(officeView);
  }
  return true;
}

function selftestOutDir() {
  if (process.env.AGY_TEAM_SELFTEST_OUT) return process.env.AGY_TEAM_SELFTEST_OUT;
  const base = app && typeof app.getPath === 'function' ? app.getPath('temp') : os.tmpdir();
  return path.join(base, 'agy-team-selftest');
}

function gptConnected(byom) {
  return Boolean(byom && byom.ok && Array.isArray(byom.accounts) && byom.accounts.some((a) => a.status === 'connected' && a.active !== false));
}

async function resolveGptConnectedFlag(explicitByom = null) {
  if (explicitByom && gptConnected(explicitByom)) return true;
  if (typeof status.getCodexStatus === 'function') {
    try {
      const cx = await status.getCodexStatus();
      if (cx && cx.loggedIn) return true;
    } catch {
      // ignore
    }
  }
  if (!explicitByom && typeof status.getByomAccounts === 'function') {
    try {
      const byom = await status.getByomAccounts();
      if (gptConnected(byom)) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

function isTrustedIpcEvent(event, win = mainWin) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  if (!event || !win.webContents || event.sender !== win.webContents) return false;
  if (!event.senderFrame || event.senderFrame !== win.webContents.mainFrame) return false;
  if (typeof event.senderFrame.url !== 'string' || !event.senderFrame.url.startsWith('file:')) return false;
  try {
    const senderPath = fileURLToPath(event.senderFrame.url);
    return normalizeRealPath(senderPath) === EXPECTED_RENDERER_PATH;
  } catch {
    return false;
  }
}

function handleIpc(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedIpcEvent(event, mainWin)) {
      throw new Error('Unauthorized IPC sender');
    }
    return handler(event, ...args);
  });
}

function ensureSafeNickId(nickInput) {
  const rawId = nickInput && typeof nickInput.id === 'string' ? nickInput.id.trim() : '';
  if (rawId && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(rawId)) return rawId;
  const base =
    String((nickInput && (nickInput.label || nickInput.authMode)) || 'nick')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'nick';
  return `${base}-${Date.now().toString(36).slice(-5)}`.slice(0, 39);
}

function createIsolatedNickProfileDir(id) {
  fs.mkdirSync(store.DATA_DIR, { recursive: true });
  const realDataDir = fs.realpathSync(store.DATA_DIR);
  const nicksRoot = path.join(store.DATA_DIR, 'nicks');
  if (fs.existsSync(nicksRoot)) {
    if (fs.lstatSync(nicksRoot).isSymbolicLink()) {
      throw new Error('Thư mục nicks không được là symlink hoặc junction');
    }
    const rootRel = path.relative(realDataDir, fs.realpathSync(nicksRoot));
    if (!rootRel || rootRel.startsWith('..') || path.isAbsolute(rootRel)) {
      throw new Error('Thư mục nicks thoát ra ngoài vùng dữ liệu an toàn');
    }
  } else {
    fs.mkdirSync(nicksRoot, { recursive: true });
  }
  const realRoot = fs.realpathSync(nicksRoot);
  const target = path.resolve(typeof store.nickProfileDir === 'function' ? store.nickProfileDir(id) : path.join(nicksRoot, id));
  const lexRel = path.relative(path.resolve(nicksRoot), target);
  if (!lexRel || lexRel.startsWith('..') || path.isAbsolute(lexRel)) {
    throw new Error('Thư mục profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  let probe = target;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.lstatSync(probe).isSymbolicLink()) {
    throw new Error('Thư mục profile hoặc thư mục cha không được là symlink hoặc junction');
  }
  const ancRel = path.relative(realRoot, fs.realpathSync(probe));
  if (ancRel.startsWith('..') || path.isAbsolute(ancRel)) {
    throw new Error('Thư mục tổ tiên của profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  fs.mkdirSync(target, { recursive: true });
  const realTarget = fs.realpathSync(target);
  const rel = path.relative(realRoot, realTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Thư mục profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  return realTarget;
}

function pruneStalePoolLocks(persisted) {
  const byId = new Map(persisted.map((t) => [t.id, t]));
  const now = Date.now();
  for (const [lockedTaskId, lockInfo] of activePoolLocks.entries()) {
    const task = byId.get(lockedTaskId);
    if (task && task.status !== 'running' && now - lockInfo.lockedAt > 15000) {
      activePoolLocks.delete(lockedTaskId);
    } else if (!task && now - lockInfo.lockedAt > 15000) {
      activePoolLocks.delete(lockedTaskId);
    }
  }
}

function findRunningByomPoolConflict(targetByomAccountId, currentTaskId, nicks) {
  const persisted = store.loadTasks();
  pruneStalePoolLocks(persisted);
  const byId = new Map(persisted.map((t) => [t.id, t]));
  for (const [lockedTaskId, lockInfo] of activePoolLocks.entries()) {
    const task = byId.get(lockedTaskId);
    if (lockedTaskId === currentTaskId) {
      if (lockInfo.byomAccountId !== targetByomAccountId) {
        return 'Việc này đang chạy với một nick ChatGPT pool khác; hãy đánh dấu Xong trước khi đổi sang nick pool khác.';
      }
      continue;
    }
    if (lockInfo.byomAccountId !== targetByomAccountId) {
      return `Đang có việc "${(task && task.title) || lockInfo.title || lockedTaskId}" giữ nick ChatGPT pool khác (${lockInfo.byomAccountId}); hãy đợi việc đó xong hoặc dùng nick codex-home độc lập.`;
    }
  }
  const nickById = new Map((Array.isArray(nicks) ? nicks : []).map((n) => [n.id, n]));
  for (const task of persisted) {
    if (!task || task.status !== 'running') continue;
    for (const a of Array.isArray(task.agents) ? task.agents : []) {
      const n = a && a.nickId ? nickById.get(a.nickId) : null;
      if (n && n.authMode === 'byom-chatgpt' && n.byomAccountId && n.byomAccountId !== targetByomAccountId) {
        if (task.id === currentTaskId) {
          return 'Việc này đang chạy với một nick ChatGPT pool khác; hãy đánh dấu Xong trước khi đổi sang nick pool khác.';
        }
        return `Đang có việc "${task.title || task.id}" chạy trên nick ChatGPT pool khác (${n.label || n.byomAccountId}); hãy đợi việc đó xong hoặc dùng nick codex-home độc lập.`;
      }
    }
  }
  return null;
}

async function buildNickCatalogResponse() {
  const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
  const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
  const availableNickModels = typeof store.availableNickModels === 'function' ? store.availableNickModels(nicks) : [];
  return { nicks, availableNickModels };
}

async function resolveNickRecord(idOrObj) {
  const rawId =
    typeof idOrObj === 'string'
      ? idOrObj
      : idOrObj && typeof idOrObj === 'object' && typeof idOrObj.id === 'string'
      ? idOrObj.id
      : '';
  const nickId = rawId.trim();
  if (!nickId || !/^[A-Za-z0-9._:-]{1,80}$/.test(nickId)) {
    throw new Error('Nick ID không hợp lệ');
  }
  const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
  const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
  let nick = catalog.find((n) => n && n.id === nickId) || saved.find((n) => n && n.id === nickId) || null;
  if (!nick && nickId === 'ag-default') nick = { id: 'ag-default', provider: 'antigravity', authMode: 'ag-default', isCurrent: true };
  if (!nick && nickId === 'codex-default') nick = { id: 'codex-default', provider: 'gpt', authMode: 'codex-default', isCurrent: true };
  if (!nick && /^ag-ck-[a-z0-9_-]{1,34}$/i.test(nickId)) {
    nick = { id: nickId, label: nickId, provider: 'antigravity', authMode: 'ag-profile', builtIn: true };
  }
  if (!nick && /^cx-ck-[a-z0-9_-]{1,34}$/i.test(nickId)) {
    nick = { id: nickId, label: nickId, provider: 'gpt', authMode: 'codex-home', builtIn: true };
  }
  if (!nick) throw new Error('Không tìm thấy hồ sơ nick.');
  return { nick, catalog, saved };
}

function buildNickLookupMap(nicks) {
  const m = new Map();
  const list = Array.isArray(nicks) ? nicks : [];
  for (const n of list) {
    if (n && n.id) m.set(n.id, n);
  }
  for (const n of list) {
    if (n && Array.isArray(n.aliasIds)) {
      for (const al of n.aliasIds) {
        const clean = typeof al === 'string' ? al.trim() : '';
        if (clean && !m.has(clean)) m.set(clean, n);
      }
    }
  }
  return m;
}

function isEligiblePrimaryOAuthNick(nick, afterSwitch = false) {
  if (!nick || typeof nick !== 'object') return false;
  if (nick.isCurrent === true || String(nick.id) === 'ag-default') return true;
  if (afterSwitch) return false;
  return Boolean(nick.canSwitchAndPin && nick.cockpitAccountId);
}

function resolveAgWindowPlan(normalized, nicks, opts = {}) {
  const afterSwitch = Boolean(opts && opts.afterSwitch === true);
  const nickMap = buildNickLookupMap(nicks);
  const distinctOAuthNicks = [];
  const seenAcctKeys = new Set();
  for (const agent of (normalized && normalized.agents) || []) {
    const n = agent && agent.nickId ? nickMap.get(agent.nickId) : null;
    if (
      n &&
      n.provider === 'antigravity' &&
      n.authMode !== 'ag-adc' &&
      n.authMode !== 'ag-windows-user'
    ) {
      const acctKey = n.cockpitAccountId ? `ck:${String(n.cockpitAccountId).trim()}` : `id:${String(n.id)}`;
      if (!seenAcctKeys.has(acctKey)) {
        seenAcctKeys.add(acctKey);
        distinctOAuthNicks.push(n);
      }
    }
  }
  if (distinctOAuthNicks.length === 0) {
    return { primarySwarmNickId: null, isolatedWindowNickIds: [] };
  }

  const eligiblePrimary = distinctOAuthNicks.filter((n) => isEligiblePrimaryOAuthNick(n, afterSwitch));
  if (eligiblePrimary.length === 0) {
    return {
      primarySwarmNickId: null,
      isolatedWindowNickIds: distinctOAuthNicks.map((n) => String(n.id)),
    };
  }

  // When not in afterSwitch mode and prompt.planTaskAgExecution is available, cross-check eligibility
  if (!afterSwitch && typeof prompt.planTaskAgExecution === 'function') {
    const backendPlan = prompt.planTaskAgExecution(normalized, nicks);
    if (backendPlan && backendPlan.primarySwarmNickId) {
      const chosen = nickMap.get(backendPlan.primarySwarmNickId);
      if (isEligiblePrimaryOAuthNick(chosen, false)) {
        return backendPlan;
      }
    } else if (backendPlan && backendPlan.primarySwarmNickId === null) {
      return backendPlan;
    }
  }

  const primary =
    eligiblePrimary.find((n) => n.isCurrent === true) ||
    eligiblePrimary.find((n) => String(n.id) === 'ag-default') ||
    eligiblePrimary[0];
  const primarySwarmNickId = String(primary.id);
  return {
    primarySwarmNickId,
    isolatedWindowNickIds: distinctOAuthNicks.map((n) => String(n.id)).filter((id) => id !== primarySwarmNickId),
  };
}

function shouldPushTaskToPrimaryChat(task, nicks, opts = {}) {
  const plan = resolveAgWindowPlan(task, nicks, opts);
  if (plan.primarySwarmNickId) return true;
  const agents = Array.isArray(task && task.agents) ? task.agents : [];
  if (!agents.length) return false;
  const isolatedSet = new Set(Array.isArray(plan.isolatedWindowNickIds) ? plan.isolatedWindowNickIds : []);
  if (isolatedSet.size === 0) return true;
  const nickMap = buildNickLookupMap(nicks);
  // If any agent runs outside the isolated AG windows (e.g. Codex CLI or ag-adc),
  // push the full orchestration prompt to the primary Antigravity chat while keeping hasSecondaryWindow=true.
  return agents.some((a) => {
    const rawId = a && typeof a.nickId === 'string' ? a.nickId.trim() : '';
    if (!rawId) return true;
    const resolved = nickMap.get(rawId);
    const canonicalId = resolved && resolved.id ? String(resolved.id) : rawId;
    return !isolatedSet.has(canonicalId);
  });
}

function cloneTaskForDispatch(task) {
  if (!task || typeof task !== 'object') return task;
  return {
    ...task,
    agents: Array.isArray(task.agents) ? task.agents.map((a) => (a && typeof a === 'object' ? { ...a } : a)) : [],
  };
}

function pickPrimarySwarmModel(normalized, nicks, opts = {}) {
  const nickMap = buildNickLookupMap(nicks);
  const plan = resolveAgWindowPlan(normalized, nicks, opts);
  const isolatedSet = new Set(plan && Array.isArray(plan.isolatedWindowNickIds) ? plan.isolatedWindowNickIds : []);

  const isPrimarySwarmAgent = (agent) => {
    if (!agent || typeof agent !== 'object') return false;
    const rawNickId = typeof agent.nickId === 'string' ? agent.nickId.trim() : '';
    if (!rawNickId) return true;
    const nick = nickMap.get(rawNickId);
    if (!nick) return rawNickId === 'ag-default';
    if (nick.provider !== 'antigravity' || nick.authMode === 'ag-adc' || nick.authMode === 'ag-windows-user') return false;
    if (isolatedSet.has(nick.id)) return false;
    if (plan && plan.primarySwarmNickId) return nick.id === plan.primarySwarmNickId;
    return false;
  };

  const nativeAgent = ((normalized && normalized.agents) || []).find(
    (a) =>
      isPrimarySwarmAgent(a) &&
      typeof a.model === 'string' &&
      a.model.trim() &&
      !a.model.toLowerCase().startsWith('byom/') &&
      !/^(?:gpt|o1|o3|o4|codex)/i.test(a.model.trim())
  );
  return (nativeAgent && nativeAgent.model.trim()) || 'gemini-4-hydrogen-high';
}

async function autoSwitchCockpitNickForTask(normalized, nicks, forceDirectSwitch = null, deps = null) {
  const dispatchTask = cloneTaskForDispatch(normalized);
  const ckImpl = deps && deps.cockpit !== undefined ? deps.cockpit : cockpit;
  const resolveCatalogFn =
    deps && typeof deps.resolveNickCatalog === 'function'
      ? deps.resolveNickCatalog
      : typeof status.resolveNickCatalog === 'function'
      ? (savedList) => status.resolveNickCatalog(savedList)
      : null;
  const loadNicksFn =
    deps && typeof deps.loadNicks === 'function'
      ? deps.loadNicks
      : typeof store.loadNicks === 'function'
      ? () => store.loadNicks()
      : () => [];
  const refreshModelsFn =
    deps && typeof deps.refreshModelsLive === 'function'
      ? deps.refreshModelsLive
      : typeof status.refreshModelsLive === 'function'
      ? () => status.refreshModelsLive(store.FILES.models)
      : null;
  const retryDelayMs = deps && Number.isFinite(deps.retryDelayMs) ? Math.max(0, Number(deps.retryDelayMs)) : 250;

  if (!ckImpl || typeof ckImpl.switchCockpitAccount !== 'function') {
    return { switched: false, nicks, dispatchTask };
  }
  if (!Array.isArray(nicks) || !dispatchTask || !Array.isArray(dispatchTask.agents) || dispatchTask.agents.length === 0) {
    return { switched: false, nicks, dispatchTask };
  }
  const nickMap = buildNickLookupMap(nicks);
  const agOAuthNicksInTask = [];
  const seenAcctKeys = new Set();
  for (const agent of dispatchTask.agents) {
    const n = agent && agent.nickId ? nickMap.get(agent.nickId) : null;
    if (
      n &&
      n.provider === 'antigravity' &&
      n.authMode !== 'ag-adc' &&
      n.authMode !== 'ag-windows-user'
    ) {
      const acctKey = n.cockpitAccountId ? `ck:${String(n.cockpitAccountId).trim()}` : `id:${String(n.id)}`;
      if (!seenAcctKeys.has(acctKey)) {
        seenAcctKeys.add(acctKey);
        agOAuthNicksInTask.push(n);
      }
    }
  }
  if (agOAuthNicksInTask.length === 0) {
    return { switched: false, nicks, dispatchTask };
  }

  const hasCurrentAgInTask = agOAuthNicksInTask.some((n) => n.isCurrent === true || String(n.id) === 'ag-default');
  let candidate = null;
  if (!hasCurrentAgInTask && forceDirectSwitch !== false) {
    // Strictly align with Rule #1: only auto-switch nicks with BOTH `canSwitchAndPin && cockpitAccountId`
    candidate = agOAuthNicksInTask.find((n) => !n.isCurrent && Boolean(n.canSwitchAndPin && n.cockpitAccountId)) || null;
  }

  if (!candidate) {
    return { switched: false, nicks, dispatchTask };
  }

  const targetDisplay = candidate.email || candidate.label || candidate.id;
  const swRes = await ckImpl.switchCockpitAccount(candidate.cockpitAccountId);
  if (!swRes || swRes.ok === false) {
    throw new Error(
      (swRes && swRes.error) || `Không chuyển được sang tài khoản ${targetDisplay} qua Cockpit Tools.`
    );
  }
  if (typeof ag.invalidateDaemonCache === 'function') ag.invalidateDaemonCache();
  if (refreshModelsFn) {
    await Promise.resolve(refreshModelsFn()).catch(() => {});
  }

  const saved = loadNicksFn();
  let refreshedNicks = nicks;
  let remappedTarget = null;
  const maxRetries = 3;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0 && retryDelayMs > 0) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
    refreshedNicks = resolveCatalogFn ? await resolveCatalogFn(saved) : nicks;
    remappedTarget = Array.isArray(refreshedNicks)
      ? refreshedNicks.find(
          (rn) =>
            rn &&
            rn.cockpitAccountId === candidate.cockpitAccountId &&
            (Boolean(rn.isCurrent) || rn.id === 'ag-default')
        ) || null
      : null;
    if (remappedTarget) break;
  }

  if (!remappedTarget || remappedTarget.cockpitAccountId !== candidate.cockpitAccountId) {
    throw new Error(
      `Cockpit Tools chưa xác nhận tài khoản chính khớp ${targetDisplay}; đã dừng để tránh gửi nhầm sang tài khoản cũ.`
    );
  }

  // Remap ONLY on the transient `dispatchTask` copy — NEVER mutate `normalized` that gets persisted to store!
  if (remappedTarget.id && remappedTarget.id !== candidate.id) {
    for (const agent of dispatchTask.agents) {
      if (agent && agent.nickId === candidate.id) {
        agent.nickId = remappedTarget.id;
      }
    }
  }
  return {
    switched: true,
    switchedTo: targetDisplay,
    remappedNickId: remappedTarget.id || candidate.id,
    nicks: refreshedNicks,
    dispatchTask,
  };
}

async function dispatchChatCore(rawInput, deps = null) {
  const storeImpl = (deps && deps.store) || store;
  const statusImpl = (deps && deps.status) || status;
  const agImpl = (deps && deps.ag) || ag;
  const accountsImpl = (deps && deps.accounts) || accounts;
  const promptImpl = (deps && deps.prompt) || prompt;
  const clipboardImpl = (deps && deps.clipboard) || clipboard;
  const isSelftest = deps && typeof deps.selftest === 'boolean' ? deps.selftest : SELFTEST;

  const unpacked =
    rawInput && typeof rawInput === 'object' && rawInput.task && typeof rawInput.task === 'object'
      ? {
          ...rawInput.task,
          ...(rawInput.chatMode ? { chatMode: rawInput.chatMode } : {}),
          ...(rawInput.conversationId !== undefined ? { conversationId: rawInput.conversationId } : {}),
        }
      : rawInput || {};
  const forceDirectSwitch =
    rawInput && typeof rawInput === 'object' && typeof rawInput.autoActivateCockpit === 'boolean'
      ? rawInput.autoActivateCockpit
      : null;

  const healed = healTaskConversationPath(unpacked);
  const normalized = storeImpl.normalizeTask(healed);
  if (!normalized.project) normalized.project = defaultAgConversationsDir();

  const savedNicks = typeof storeImpl.loadNicks === 'function' ? storeImpl.loadNicks() : [];
  let nicks = typeof statusImpl.resolveNickCatalog === 'function' ? await statusImpl.resolveNickCatalog(savedNicks) : [];
  const switchRes = await autoSwitchCockpitNickForTask(normalized, nicks, forceDirectSwitch, deps);
  nicks = switchRes.nicks;
  const dispatchTask = switchRes.dispatchTask || cloneTaskForDispatch(normalized);

  const m = storeImpl.loadModels();
  const isGptConn =
    deps && typeof deps.gptConnected === 'boolean' ? deps.gptConnected : await resolveGptConnectedFlag();
  const ids = new Set(storeImpl.availableModels(m.models, { gptConnected: isGptConn }).map((x) => x.id));
  const v = storeImpl.validateTask(dispatchTask, ids, nicks);
  if (!v.ok) throw new Error(v.errors.join(' '));

  const promptText = promptImpl.buildTaskPrompt(dispatchTask, storeImpl.FILES.models, nicks);
  const secondaryPrompt =
    typeof promptImpl.buildSecondaryAgPrompt === 'function'
      ? promptImpl.buildSecondaryAgPrompt(dispatchTask, storeImpl.FILES.models, nicks)
      : null;
  const postSwitchPlan = resolveAgWindowPlan(dispatchTask, nicks, { afterSwitch: true });
  const pushPrimary = shouldPushTaskToPrimaryChat(dispatchTask, nicks, { afterSwitch: true });
  const hasSecondaryWindow = Boolean(secondaryPrompt) || postSwitchPlan.isolatedWindowNickIds.length > 0;

  if (!pushPrimary) {
    const isolatedOut = String(secondaryPrompt || promptText || '');
    lastClipboardWrite = isolatedOut;
    if (isolatedOut.length > 0 && clipboardImpl && typeof clipboardImpl.writeText === 'function') {
      clipboardImpl.writeText(isolatedOut);
    }
    const savedTask = storeImpl.upsertTask({
      ...normalized,
      status: 'running',
    });
    return {
      ok: true,
      pushed: false,
      mode: 'isolated-only',
      conversationId: normalized.conversationId || null,
      switchedTo: switchRes.switchedTo || null,
      hasSecondaryWindow: true,
      prompt: isolatedOut,
      task: savedTask,
    };
  }

  lastClipboardWrite = String(promptText || '');
  if (lastClipboardWrite.length > 0 && clipboardImpl && typeof clipboardImpl.writeText === 'function') {
    clipboardImpl.writeText(lastClipboardWrite);
  }

  const primaryNativeModel = pickPrimarySwarmModel(dispatchTask, nicks, { afterSwitch: true });
  const postNickMap = buildNickLookupMap(nicks);
  const primaryNickObj = postSwitchPlan.primarySwarmNickId ? postNickMap.get(postSwitchPlan.primarySwarmNickId) : null;
  const expectedEmail = primaryNickObj && typeof primaryNickObj.email === 'string' && primaryNickObj.email.trim()
    ? primaryNickObj.email.trim()
    : null;
  const requireAccountMatch = Boolean(switchRes.switched && expectedEmail);

  try {
    const dispatchRes = await agImpl.dispatchPromptToChat({
      title: `Việc: ${normalized.title}`,
      model: primaryNativeModel,
      prompt: promptText,
      chatMode: normalized.chatMode,
      conversationId: normalized.conversationId,
      expectedEmail,
      requireAccountMatch,
    });
    const finalConvId = dispatchRes.conversationId || dispatchRes.id || normalized.conversationId || null;
    // Persist `normalized` (original stable nickIds), NEVER `dispatchTask` with dynamic `ag-default` alias!
    const savedTask = storeImpl.upsertTask({
      ...normalized,
      status: 'running',
      conversationId: finalConvId,
      chatMode: finalConvId ? 'existing' : normalized.chatMode,
    });
    const shouldFocusAg = !isSelftest && !(rawInput && typeof rawInput === 'object' && rawInput.focusAgApp === false);
    const targetDaemonPid = Number.isInteger(dispatchRes && dispatchRes.daemonPid) ? dispatchRes.daemonPid : 0;
    if (shouldFocusAg && targetDaemonPid > 0 && typeof accountsImpl.bringAgToFront === 'function') {
      accountsImpl.bringAgToFront({ targetPid: targetDaemonPid });
    }
    return {
      ok: true,
      pushed: true,
      mode: dispatchRes.mode || (normalized.chatMode === 'existing' ? 'existing' : 'created'),
      conversationId: finalConvId,
      switchedTo: switchRes.switchedTo || null,
      hasSecondaryWindow,
      prompt: promptText,
      task: savedTask,
    };
  } catch (err) {
    if (err && (err.code === 'AG_ACCOUNT_MISMATCH' || err.code === 'AG_ACCOUNT_UNVERIFIED')) {
      throw err;
    }
    const rawErr = (err && err.message) || String(err || 'Không kết nối được Antigravity daemon');
    const safeErr = typeof statusImpl.redactSecrets === 'function' ? statusImpl.redactSecrets(rawErr) : office.redactSecrets(rawErr);
    const savedTask = storeImpl.upsertTask({
      ...normalized,
      status: 'running',
    });
    return {
      ok: true,
      pushed: false,
      mode: 'clipboard',
      conversationId: normalized.conversationId || null,
      switchedTo: switchRes.switchedTo || null,
      hasSecondaryWindow,
      prompt: promptText,
      error: safeErr,
      task: savedTask,
    };
  }
}

function registerIpc() {
  handleIpc('status:all', () => status.getAllStatus());

  handleIpc('models:load', async (_e, opts = {}) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const m = store.loadModels();
    const isGptConn = await resolveGptConnectedFlag(safeOpts.byom || null);
    const available = store.availableModels(m.models, { gptConnected: isGptConn });
    return { ...m, available };
  });
  handleIpc('models:refreshPrompt', () => prompt.buildRefreshModelsPrompt(store.FILES.models));
  handleIpc('models:refreshLive', async () => {
    const p = await status.refreshModelsLive(store.FILES.models);
    return { ok: true, count: p.models.length, capturedAt: p.capturedAt };
  });

  handleIpc('nicks:catalog', () => buildNickCatalogResponse());
  handleIpc('nicks:refreshQuota', async (_e, idOrObj) => {
    const rawId =
      typeof idOrObj === 'string'
        ? idOrObj
        : idOrObj && typeof idOrObj === 'object' && typeof idOrObj.id === 'string'
        ? idOrObj.id
        : '';
    const nickId = rawId.trim();
    let refreshError = null;
    try {
      let nick = null;
      if (nickId) {
        const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
        const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
        nick = catalog.find((n) => n && n.id === nickId) || saved.find((n) => n && n.id === nickId) || null;
      }
      if (nick && nick.authMode === 'ag-adc' && nick.profileDir && nick.gcpProject) {
        const safeProfileDir =
          typeof store.verifySafeNickPath === 'function'
            ? store.verifySafeNickPath(path.resolve(store.DATA_DIR, 'nicks'), nick.profileDir)
            : nick.profileDir;
        const qRes = await status.getAgyQuota({
          CLOUDSDK_CONFIG: safeProfileDir,
          AGY_ADC_AUTH: 'true',
          GOOGLE_CLOUD_QUOTA_PROJECT: nick.gcpProject,
        });
        if (qRes && qRes.ok === false) {
          throw new Error(qRes.error || 'Không lấy được hạn mức Google Cloud ADC');
        }
      } else if (nick && (nick.authMode === 'codex-default' || nick.authMode === 'codex-home' || nick.provider === 'gpt')) {
        const cxRes = await status.getCodexStatus();
        if (cxRes && cxRes.ok === false) {
          throw new Error(cxRes.error || cxRes.login || 'Không kiểm tra được trạng thái GPT · Codex');
        }
      } else if (typeof status.refreshModelsLive === 'function') {
        await status.refreshModelsLive(store.FILES.models);
      }
    } catch (err) {
      const rawMsg = (err && err.message) || String(err || 'Lỗi khi làm mới hạn mức');
      refreshError = typeof status.redactSecrets === 'function' ? status.redactSecrets(rawMsg) : office.redactSecrets(rawMsg);
    }
    const catalogRes = await buildNickCatalogResponse();
    return {
      ok: !refreshError,
      refreshError: refreshError || null,
      refreshedAt: new Date().toISOString(),
      ...catalogRes,
    };
  });
  handleIpc('nicks:save', async (_e, nickInput) => {
    if (!nickInput || typeof nickInput !== 'object') throw new Error('Dữ liệu nick không hợp lệ');
    if (nickInput.authMode === 'byom-api' || nickInput.authMode === 'byom-chatgpt') {
      throw new Error('Chế độ BYOM đã được gỡ bỏ; hãy dùng hồ sơ Antigravity hoặc GPT · Codex chính thức.');
    }
    const id = ensureSafeNickId(nickInput);
    const payload = { ...nickInput, id };
    delete payload.profileDir;
    if (payload.authMode === 'codex-home' || payload.authMode === 'ag-adc' || payload.authMode === 'ag-profile') {
      payload.profileDir = createIsolatedNickProfileDir(id);
    }
    delete payload.apiKey;
    delete payload.token;
    delete payload.password;
    if (typeof store.upsertNick === 'function') store.upsertNick(payload);
    if (typeof status.refreshModelsLive === 'function') {
      await status.refreshModelsLive(store.FILES.models).catch(() => {});
    }
    return buildNickCatalogResponse();
  });
  handleIpc('nicks:delete', async (_e, id) => {
    if (typeof store.deleteNick === 'function') store.deleteNick(id);
    return buildNickCatalogResponse();
  });
  handleIpc('nicks:login', (_e, idOrObj) =>
    withPoolLock(async () => {
      let { nick, catalog } = await resolveNickRecord(idOrObj);
      if (nick.authMode === 'ag-profile' || nick.authMode === 'codex-home') {
        const safeId = ensureSafeNickId(nick);
        nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
      }
      if (nick.authMode === 'byom-chatgpt' && nick.byomAccountId) {
        const conflict = findRunningByomPoolConflict(nick.byomAccountId, null, catalog);
        if (conflict) throw new Error(conflict);
      }
      const r = await accounts.loginNick(nick);
      return { ok: Boolean(r && r.ok), hint: (r && r.hint) || '' };
    })
  );
  handleIpc('nicks:activate', (_e, idOrObj) =>
    withPoolLock(async () => {
      let { nick } = await resolveNickRecord(idOrObj);

      if (nick.cockpitAccountId && nick.provider === 'antigravity' && !nick.isCurrent && cockpit && typeof cockpit.switchCockpitAccount === 'function') {
        await cockpit.switchCockpitAccount(nick.cockpitAccountId);
        if (typeof ag.invalidateDaemonCache === 'function') ag.invalidateDaemonCache();
        if (typeof status.refreshModelsLive === 'function') {
          await status.refreshModelsLive(store.FILES.models).catch(() => {});
        }
        return {
          ok: true,
          switchedTo: nick.email || nick.label || nick.id,
          hint: 'Đã kích hoạt tài khoản trên Antigravity qua Cockpit Tools!',
          ...(await buildNickCatalogResponse()),
        };
      }

      if (
        (nick.authMode === 'codex-home' || nick.provider === 'gpt' || nick.provider === 'codex') &&
        !nick.isCurrent &&
        cockpit &&
        typeof cockpit.switchCodexAuthFromProfile === 'function'
      ) {
        const safeId = ensureSafeNickId(nick);
        const safeProfileDir = createIsolatedNickProfileDir(safeId);
        if (fs.existsSync(path.join(safeProfileDir, 'auth.json'))) {
          await cockpit.switchCodexAuthFromProfile(safeProfileDir);
          return {
            ok: true,
            switchedTo: nick.email || nick.label || nick.id,
            hint: 'Đã kích hoạt tài khoản GPT · Codex sang phiên mặc định (~/.codex)!',
            ...(await buildNickCatalogResponse()),
          };
        }
      }

      if (nick.isCurrent) {
        try {
          await accounts.openNickWindow(nick);
        } catch {
          // ignore if app binary is absent
        }
        return {
          ok: true,
          alreadyCurrent: true,
          switchedTo: nick.email || nick.label || nick.id,
          hint: `Tài khoản ${nick.email || nick.label || nick.id} đang kích hoạt sẵn.`,
          ...(await buildNickCatalogResponse()),
        };
      }

      if (nick.authMode === 'ag-profile' || nick.authMode === 'codex-home' || /^ag-ck-[a-z0-9_-]{1,34}$/i.test(nick.id)) {
        const safeId = ensureSafeNickId(nick);
        nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
      }
      const openRes = await accounts.openNickWindow(nick);
      return {
        ok: Boolean(openRes && openRes.ok !== false),
        switchedTo: nick.email || nick.label || nick.id,
        hint: (openRes && openRes.hint) || 'Đã mở cửa sổ ứng dụng cho tài khoản.',
        ...(await buildNickCatalogResponse()),
      };
    })
  );
  handleIpc('nicks:open', (_e, idOrObj) =>
    withPoolLock(async () => {
      let { nick } = await resolveNickRecord(idOrObj);
      if (
        nick.authMode === 'ag-profile' ||
        nick.authMode === 'codex-home' ||
        (!nick.isCurrent && /^ag-ck-[a-z0-9_-]{1,34}$/i.test(String(nick.id || '')))
      ) {
        const safeId = ensureSafeNickId(nick);
        nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
      }
      const r = await accounts.openNickWindow(nick);
      return {
        ok: Boolean(r && r.ok !== false),
        mode: (r && r.mode) || null,
        hint: (r && r.hint) || 'Đã mở cửa sổ ứng dụng.',
      };
    })
  );

  handleIpc('tasks:list', () => store.loadTasks().map((t) => healTaskConversationPath(t)));
  handleIpc('tasks:save', (_e, rawT) =>
    withPoolLock(async () => {
      const t = healTaskConversationPath(rawT);
      const saved = store.upsertTask(t);
      if (saved && saved.status !== 'running') {
        activePoolLocks.delete(saved.id);
      }
      return saved;
    })
  );
  handleIpc('tasks:delete', (_e, id) =>
    withPoolLock(async () => {
      activePoolLocks.delete(id);
      return store.deleteTask(id);
    })
  );
  handleIpc('tasks:validate', async (_e, rawT) => {
    const t = healTaskConversationPath(rawT);
    const m = store.loadModels();
    const isGptConn = await resolveGptConnectedFlag();
    const ids = new Set(store.availableModels(m.models, { gptConnected: isGptConn }).map((x) => x.id));
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : null;
    return store.validateTask(store.normalizeTask(t), ids, nicks);
  });
  handleIpc('tasks:prompt', async (_e, rawT) => {
    const healed = healTaskConversationPath(rawT || {});
    const norm = store.normalizeTask(healed);
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
    const nickMap = new Map((Array.isArray(nicks) ? nicks : []).map((n) => [n.id, n]));
    if (!norm.title) norm.title = norm.goal ? norm.goal.slice(0, 48) : 'Việc mới';
    if (!norm.project) norm.project = defaultAgConversationsDir();
    const rawAgents = norm.agents.length
      ? norm.agents
      : [{ name: 'agent-1', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: norm.goal || 'Thực hiện yêu cầu' }];
    norm.agents = rawAgents.map((a, idx) => {
      const nick = a.nickId ? nickMap.get(a.nickId) : null;
      const fallbackModel =
        a.model ||
        (nick && Array.isArray(nick.availableModels) && nick.availableModels[0] && nick.availableModels[0].id) ||
        (nick && Array.isArray(nick.models) && nick.models[0] && nick.models[0].id) ||
        'gemini-4-hydrogen-high';
      return {
        ...a,
        name: a.name || `agent-${idx + 1}`,
        model: fallbackModel,
        mission: a.mission || norm.goal || 'Thực hiện phần việc được phân công',
      };
    });
    return prompt.buildTaskPrompt(norm, store.FILES.models, nicks);
  });
  handleIpc('tasks:secondaryAgPrompt', async (_e, rawT, targetNickId) => {
    const healed = healTaskConversationPath(rawT || {});
    const norm = store.normalizeTask(healed);
    if (!norm.title) norm.title = norm.goal ? norm.goal.slice(0, 48) : 'Việc mới';
    if (!norm.project) norm.project = defaultAgConversationsDir();
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
    const cleanTargetId = typeof targetNickId === 'string' && targetNickId.trim() ? targetNickId.trim() : null;
    return prompt.buildSecondaryAgPrompt(norm, store.FILES.models, nicks, cleanTargetId);
  });
  handleIpc('tasks:prepareDispatch', (_e, rawT) =>
    withPoolLock(async () => {
      const normalized = store.normalizeTask(healTaskConversationPath(rawT || {}));
      if (!normalized.project) normalized.project = defaultAgConversationsDir();
      const savedNicksSync = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
      pruneStalePoolLocks(store.loadTasks());
      const m = store.loadModels();
      const isGptConn = await resolveGptConnectedFlag();
      const ids = new Set(store.availableModels(m.models, { gptConnected: isGptConn }).map((x) => x.id));
      let nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(savedNicksSync) : null;
      let dispatchTask = cloneTaskForDispatch(normalized);
      if (nicks) {
        const sw = await autoSwitchCockpitNickForTask(normalized, nicks);
        nicks = sw.nicks;
        dispatchTask = sw.dispatchTask || dispatchTask;
      }
      const v = store.validateTask(dispatchTask, ids, nicks);
      if (!v.ok) throw new Error(v.errors.join(' '));
      return {
        ok: true,
        prompt: prompt.buildTaskPrompt(dispatchTask, store.FILES.models, nicks),
      };
    })
  );
  handleIpc('ag:dispatchChat', (_e, rawInput) => withPoolLock(() => dispatchChatCore(rawInput)));

  handleIpc('project:choose', async (_e, current) => {
    const startDir = current && typeof current === 'string' && fs.existsSync(current) ? current : defaultAgConversationsDir();
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'], defaultPath: startDir });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  handleIpc('ag:pickConversation', async (_e, currentDir) => {
    const startDir =
      currentDir && typeof currentDir === 'string' && fs.existsSync(currentDir) ? currentDir : defaultAgConversationsDir();
    const r = await dialog.showOpenDialog({
      title: 'Chọn file chat hiện có trong Antigravity conversations',
      defaultPath: startDir,
      properties: ['openFile'],
      filters: [{ name: 'Antigravity Conversations', extensions: ['db', 'pb'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const parsed = swarm.extractConvIdFromPath(r.filePaths[0]);
    if (!parsed) return null;
    return { project: parsed.dir, conversationId: parsed.convId };
  });

  handleIpc('clipboard:write', (_e, text) => {
    const str = String(text ?? '');
    lastClipboardWrite = str;
    if (str.length === 0) clipboard.clear();
    else clipboard.writeText(str);
    return { ok: true, length: str.length };
  });

  handleIpc('ag:info', async () => {
    const info = ag.getLsInfo();
    const conversationsDir = defaultAgConversationsDir();
    if (!info.available) return { ...info, connected: false, conversationsDir };
    const p = await ag.ping();
    return { ...info, connected: p.ok, error: p.error || null, conversationsDir };
  });
  handleIpc('ag:conversations', async (_e, customDir) => {
    const defaultDir = defaultAgConversationsDir();
    const targetDir =
      customDir && typeof customDir === 'string' && fs.existsSync(customDir) && fs.statSync(customDir).isDirectory()
        ? customDir
        : defaultDir;
    const items = swarm.listAgConversations(targetDir, swarm.DEFAULT_BRAIN_ROOT, 60);
    const info = ag.getLsInfo();
    if (info.available) {
      try {
        const lsRes = await ag.callLs('ListConversations', { pageSize: 40 });
        const lsList = Array.isArray(lsRes && lsRes.conversations) ? lsRes.conversations : [];
        const byId = new Map(items.map((it) => [it.convId, it]));
        for (const c of lsList) {
          const cid = c && typeof c.id === 'string' ? c.id : '';
          if (!swarm.isValidConvId(cid)) continue;
          const lsTitle = (c.annotations && c.annotations.title) || c.title || '';
          if (byId.has(cid)) {
            if (lsTitle && /^Chat\s+/i.test(byId.get(cid).title)) {
              byId.get(cid).title = String(lsTitle).slice(0, 68);
            }
          } else {
            items.unshift({
              convId: cid,
              title: String(lsTitle || `Chat ${cid.slice(0, 8)}`).slice(0, 68),
              updatedAt: c.updatedTime || c.createTime || null,
              isSwarm: false,
              isSubagent: false,
              memberCount: 0,
            });
          }
        }
      } catch {
        // ignore LS enrichment errors
      }
    }
    return {
      conversationsDir: targetDir,
      defaultConversationsDir: defaultDir,
      items,
    };
  });
  handleIpc('ag:create', (_e, args) => ag.createConversation(args));
  handleIpc('ag:runState', (_e, id) => ag.getRunState(id));

  handleIpc('swarm:board', (_e, convId, since) => swarm.readBoard(swarm.DEFAULT_BRAIN_ROOT, convId, since || 0));
  handleIpc('swarm:transcript', (_e, convId, limit) => swarm.readTranscriptTail(swarm.DEFAULT_BRAIN_ROOT, convId, limit || 28));
  handleIpc('swarm:members', (_e, convId) => swarm.readMembers(swarm.DEFAULT_BRAIN_ROOT, convId));
  handleIpc('swarm:sessions', () => swarm.listSwarmSessions());

  handleIpc('acct:loginChatGPT', () => accounts.loginChatGPT());
  handleIpc('acct:loginCodex', () => accounts.loginCodex());
  handleIpc('acct:openAgIde', (_e, rawArg) => {
    const projectDir =
      typeof rawArg === 'string'
        ? rawArg
        : rawArg && typeof rawArg === 'object' && typeof rawArg.projectDir === 'string'
        ? rawArg.projectDir
        : undefined;
    const newWindow = Boolean(rawArg && typeof rawArg === 'object' && rawArg.newWindow === true);
    return accounts.openAgIde({ projectDir, newWindow });
  });
  handleIpc('acct:openAgAgent', (_e, rawArg) => {
    const newWindow = Boolean(rawArg && typeof rawArg === 'object' && rawArg.newWindow === true);
    return accounts.openAgentApp({ newWindow });
  });
  handleIpc('acct:openAgCli', (_e, rawArg) => {
    const projectDir =
      typeof rawArg === 'string'
        ? rawArg
        : rawArg && typeof rawArg === 'object' && typeof rawArg.projectDir === 'string'
        ? rawArg.projectDir
        : undefined;
    return accounts.openAgCli({ projectDir });
  });
  handleIpc('acct:openAntigravity', () => accounts.openAgentApp());
  handleIpc('acct:openCockpit', () => accounts.openCockpitTools());
  handleIpc('acct:verifyWeb', (_e, idOrObj) =>
    withPoolLock(async () => {
      const rawId =
        typeof idOrObj === 'string'
          ? idOrObj
          : idOrObj && typeof idOrObj === 'object' && typeof idOrObj.id === 'string'
          ? idOrObj.id
          : '';
      const nickId = rawId.trim();
      let nick = null;
      if (nickId) {
        const resolved = await resolveNickRecord(nickId).catch(() => null);
        nick = resolved ? resolved.nick : null;
        if (nick && nick.authMode === 'ag-profile') {
          const safeId = ensureSafeNickId(nick);
          nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
        }
      }
      return accounts.verifyNickWeb(nick);
    })
  );
  handleIpc('acct:openAiStudioKeyPage', () => shell.openExternal('https://aistudio.google.com/apikey'));
  handleIpc('acct:chatgptAction', (_e, action, id) =>
    withPoolLock(async () => accounts.chatgptAction(action, id))
  );
  handleIpc('acct:addProvider', (_e, args) => accounts.addApiProvider(args));
  handleIpc('acct:presets', () => accounts.PRESETS);
  handleIpc('acct:loginGitHub', () => accounts.loginGitHub());
  handleIpc('acct:surfaceLogin', (_e, provider, surface, info) => accounts.surfaceLogin(provider, surface, info));

  handleIpc('office:status', async () => {
    const st = await office.status(officeFloor());
    return { ...st, mouseMode: officeMouseMode(), lowLag: officeLowLag() };
  });
  handleIpc('office:setMouseMode', async (_e, mode) => {
    const next = mode === 'fps' ? 'fps' : 'drag';
    saveSettings({ officeMouseMode: next });
    if (officeView && officeView.webContents && !(typeof officeView.webContents.isDestroyed === 'function' && officeView.webContents.isDestroyed())) {
      if (isOfficeOrigin(officeView.webContents.getURL())) {
        await officeView.webContents
          .executeJavaScript(`window.__agySetOfficeMouseMode && window.__agySetOfficeMouseMode(${JSON.stringify(next)});`)
          .catch(() => {});
      }
    }
    return { ok: true, mouseMode: next };
  });
  handleIpc('office:setLowLag', async (_e, enabled) => {
    const next = Boolean(enabled);
    saveSettings({ officeLowLag: next });
    if (officeView && officeView.webContents && !(typeof officeView.webContents.isDestroyed === 'function' && officeView.webContents.isDestroyed())) {
      if (isOfficeOrigin(officeView.webContents.getURL())) {
        await officeView.webContents
          .executeJavaScript(`window.__agySetOfficeLowLag && window.__agySetOfficeLowLag(${JSON.stringify(next)});`)
          .catch(() => {});
      }
    }
    return { ok: true, lowLag: next };
  });
  handleIpc('office:start', async () => {
    const r = await office.start(officeFloor(), loadSettings().officeAgent || 'codex');
    if (officeView) officeView.webContents.loadURL(office.URL);
    return r;
  });
  handleIpc('office:stop', () => office.stop());
  handleIpc('office:show', (_e, bounds) => showOffice(bounds));
  handleIpc('office:hide', () => hideOffice());
  handleIpc('office:reload', () => {
    if (officeView) officeView.webContents.loadURL(office.URL);
    return true;
  });
  handleIpc('office:openExternal', () => shell.openExternal(office.URL));
  handleIpc('office:copyPassword', () => {
    const pw = office.readPassword(officeFloor());
    if (pw) clipboard.writeText(pw);
    return Boolean(pw);
  });
  handleIpc('office:chooseFloor', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'], defaultPath: officeFloor() });
    if (r.canceled || !r.filePaths[0]) return null;
    saveSettings({ officeFloor: r.filePaths[0] });
    return r.filePaths[0];
  });

  handleIpc('overlay:status', () => liveOverlay.status());
  handleIpc('overlay:toggle', (_e, forceEnable) => {
    const st = liveOverlay.toggle(typeof forceEnable === 'boolean' ? forceEnable : undefined);
    saveSettings({ liveOverlayEnabled: st.enabled });
    return st;
  });
}

function startDevLiveReload() {
  if (!DEV_MODE) return;
  const targets = [path.join(__dirname, 'renderer'), path.join(__dirname, 'overlay')];
  let debounce = null;
  for (const dir of targets) {
    if (!fs.existsSync(dir)) continue;
    try {
      const w = fs.watch(dir, { recursive: true }, (_evt, filename) => {
        if (!filename || String(filename).endsWith('.tmp')) return;
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          if (mainWin && !mainWin.isDestroyed()) {
            mainWin.webContents.reloadIgnoringCache();
          }
          liveOverlay.reload();
        }, 160);
      });
      devWatchers.push(w);
    } catch {
      // ignore if recursive watch unsupported
    }
  }
}

function stopDevLiveReload() {
  while (devWatchers.length) {
    const w = devWatchers.pop();
    try {
      w.close();
    } catch {
      // ignore
    }
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: true,
    ...(SELFTEST ? { width: 1360, height: 860, x: 40, y: 40, skipTaskbar: true } : {}),
    backgroundColor: '#0e0f12',
    title: 'AGY Team Console',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => {
    e.preventDefault();
  });
  win.on('blur', () => {
    resetOfficeViewInput(false, true);
  });
  win.on('resize', () => {
    resetOfficeViewInput(false, false);
  });
  win.on('closed', () => {
    if (mainWin === win) mainWin = null;
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (SELFTEST) {
    win.setAlwaysOnTop(true, 'pop-up-menu');
  }
  mainWin = win;
  return win;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function runSelftest(win) {
  const outDir = selftestOutDir();
  const result = { startedAt: new Date().toISOString(), shots: [], console: [] };
  win.webContents.on('console-message', (...args) => {
    const e = args[0] && typeof args[0] === 'object' && 'message' in args[0] ? args[0] : { level: args[1], message: args[2], lineNumber: args[3], sourceId: args[4] };
    result.console.push(`[${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    for (let i = 0; i < 40; i++) {
      const ready = await win.webContents.executeJavaScript('Boolean(window.__agyInitReady)').catch(() => false);
      if (ready) break;
      await delay(300);
    }
    fs.mkdirSync(outDir, { recursive: true });
    const steps = [
      ['board', 'window.__ui.setTheme("midnight","blue"); window.__ui.view("board")', 1200],
      ['task', 'window.__ui.openFirstTask(); if (window.__ui.setDrawerSize) window.__ui.setDrawerSize(760, 680)', 1200],
      [
        'task-resized',
        'if (window.__ui && window.__ui.setDrawerSize) window.__ui.setDrawerSize(1220, 780); const agGrid = document.getElementById("d-agents"); if (agGrid) agGrid.scrollIntoView({ block: "center" })',
        1200,
      ],
      ['accounts', 'window.__ui.view("accounts"); window.scrollTo(0, 0)', 1500],
      ['theme', 'window.__ui.view("board"); window.__ui.setTheme("forest","violet"); window.__ui.openThemePicker(true)', 1000],
      ['office', 'window.__ui.openThemePicker(false); window.__ui.setTheme("midnight","blue"); window.__ui.view("office")', 7000],
    ];
    for (const [name, js, wait] of steps) {
      if (name === 'office') {
        if (!(await office.isUp())) {
          try {
            await office.start(officeFloor(), 'codex');
            result.officeStartedBySelftest = true;
          } catch (e) {
            result.console.push(`office start failed: ${e.message}`);
          }
        }
        win.setPosition(40, 40);
      }
      const r = await win.webContents.executeJavaScript(`try { ${js}; 'ok' } catch (e) { 'ERR ' + e.message }`);
      result.console.push(`${name}: ${r}`);
      await delay(wait);
      await win.webContents
        .executeJavaScript('new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)))')
        .catch(() => {});
      let img;
      try {
        img = await win.webContents.capturePage();
      } catch (e) {
        result.console.push(`capture ${name} failed: ${e.message}`);
        continue;
      }
      const file = path.join(outDir, `${result.shots.length + 1}-${name}.png`);
      fs.writeFileSync(file, img.toPNG());
      result.shots.push(file);
      if (name === 'office' && officeView && mainWin.contentView.children.includes(officeView)) {
        result.officeBounds = officeView.getBounds();
        result.officeUrl = officeView.webContents.getURL();
        result.officeSignedIn = await officeView.webContents.executeJavaScript("fetch('/api/whoami').then(r => r.ok).catch(() => false)");
        result.officeInputGuardInstalled = await officeView.webContents
          .executeJavaScript('Boolean(window.__agyOfficeInputGuardInstalled)')
          .catch(() => false);
        result.officeLowLag = await officeView.webContents
          .executeJavaScript('Boolean(window.__agyOfficeInputGuardApi && window.__agyOfficeInputGuardApi.getLowLag())')
          .catch(() => false);
        try {
          const inner = await officeView.webContents.capturePage();
          const innerFile = path.join(outDir, `${result.shots.length}-office-view.png`);
          fs.writeFileSync(innerFile, inner.toPNG());
          result.shots.push(innerFile);
        } catch (e) {
          result.console.push(`capture office view failed: ${e.message}`);
        }
      }
    }
    result.tasks = store.loadTasks().length;
    if (process.env.AGY_TEAM_E2E === '1') {
      const prevClip = String(clipboard.readText() || '');
      try {
        const e2eJson = await win.webContents.executeJavaScript(`(async () => {
          window.__ui.view('accounts');
          await new Promise(r => setTimeout(r, 250));
          const cockpitCardsCount = document.querySelectorAll('.ck-card').length;

          window.__ui.view('board');
          document.getElementById('btn-new').click();
          await new Promise(r => setTimeout(r, 150));

          const measureTile = () => {
            const tile = document.querySelector('#d-agents .agent') || document.querySelector('.agent');
            const drawer = document.getElementById('drawer');
            const tr = tile ? tile.getBoundingClientRect() : null;
            const dr = drawer ? drawer.getBoundingClientRect() : null;
            return {
              drawerWidth: dr ? Math.round(dr.width) : 0,
              drawerHeight: dr ? Math.round(dr.height) : 0,
              tileWidth: tr ? Math.round(tr.width) : 0,
              tileHeight: tr ? Math.round(tr.height) : 0,
              isSquare: Boolean(tr && tr.width > 0 && Math.abs(tr.width - tr.height) <= 4),
            };
          };

          if (window.__ui && typeof window.__ui.setDrawerSize === 'function') {
            window.__ui.setDrawerSize(680, 580);
            await new Promise(r => setTimeout(r, 100));
          }
          const before = measureTile();

          let medium = null;
          if (window.__ui && typeof window.__ui.setDrawerSize === 'function') {
            window.__ui.setDrawerSize(760, 640);
            await new Promise(r => setTimeout(r, 100));
            medium = measureTile();
          }

          let setDrawerResult = null;
          if (window.__ui && typeof window.__ui.setDrawerSize === 'function') {
            setDrawerResult = window.__ui.setDrawerSize(1120, 740);
            await new Promise(r => setTimeout(r, 100));
          }
          const after = measureTile();

          const squareTileInfo = {
            before,
            medium,
            after,
            setDrawerResult,
            drawerExpanded: after.drawerWidth > before.drawerWidth,
            tileAdapted: after.tileWidth !== before.tileWidth || Boolean(medium && medium.tileWidth > before.tileWidth),
            isSquareBefore: before.isSquare,
            isSquareAfter: after.isSquare,
          };

          const defaultProj = String((document.getElementById('d-project') && document.getElementById('d-project').value) || '');
          const promptReturned = String((await window.__ui.copyCurrentPrompt()) || '');
          const copyBtnText = String((document.getElementById('d-copy') && document.getElementById('d-copy').textContent) || '');
          document.getElementById('btn-lang').click();
          const langAfter = String((document.getElementById('btn-lang') && document.getElementById('btn-lang').textContent) || '');
          document.getElementById('btn-lang').click();
          document.getElementById('office-mouse-btn').click();
          await new Promise(r => setTimeout(r, 250));
          const mouseLabelAfter = String((document.getElementById('office-mouse-btn') && document.getElementById('office-mouse-btn').textContent) || '');
          document.getElementById('office-mouse-btn').click();
          await new Promise(r => setTimeout(r, 150));
          return { defaultProj, promptReturned, copyBtnText, langAfter, mouseLabelAfter, cockpitCardsCount, squareTileInfo };
        })()`);
        const rawClip = String(clipboard.readText() || '');
        const copiedText =
          (rawClip.includes('/swarm') ? rawClip : '') ||
          (lastClipboardWrite.includes('/swarm') ? lastClipboardWrite : '') ||
          String(e2eJson.promptReturned || '') ||
          rawClip;
        result.e2e = {
          ...e2eJson,
          promptReturned: undefined,
          defaultProjIsAgConvs: String(e2eJson.defaultProj || '').includes('conversations'),
          clipboardHasSwarm: copiedText.includes('/swarm') && copiedText.includes('AGY_EXECUTION_MANIFEST'),
          copiedLength: copiedText.length,
        };
      } finally {
        if (prevClip && prevClip.length > 0) clipboard.writeText(prevClip);
        else clipboard.clear();
      }
    }
    const m = store.loadModels();
    const isGptConn = await resolveGptConnectedFlag();
    result.models = m.models.length;
    result.availableModels = store.availableModels(m.models, { gptConnected: isGptConn }).length;
    result.lsAvailable = ag.getLsInfo().available;
    result.ok = !result.console.some((l) => l.startsWith('[error]') || l.startsWith('[3]') || l.includes(': ERR'));
  } catch (e) {
    result.ok = false;
    result.error = e.stack || e.message;
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'selftest.json'), JSON.stringify(result, null, 2), 'utf8');
  office.stop();
  app.exit(result.ok ? 0 : 1);
}

if (app && typeof app.whenReady === 'function') {
  app.whenReady().then(() => {
    if (SELFTEST && !process.env.AGY_SELFTEST_REAL_ACCOUNTS) {
      process.env.AGY_SELFTEST_DEMO_ACCOUNTS = '1';
    } else if (!SELFTEST) {
      purgeLegacyByomDataOnDisk();
    }
    registerIpc();
    const win = createWindow();
    if (SELFTEST) {
      runSelftest(win);
    } else {
      startDevLiveReload();
      if (loadSettings().liveOverlayEnabled) {
        liveOverlay.start();
      }
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    stopDevLiveReload();
    liveOverlay.stop();
    office.stop();
  });

  app.on('window-all-closed', () => {
    stopDevLiveReload();
    liveOverlay.stop();
    office.stop();
    if (process.platform !== 'darwin') app.quit();
  });
}

module.exports = {
  isOfficeOrigin,
  isTrustedIpcEvent,
  purgeLegacyByomDataOnDisk,
  resolveAgWindowPlan,
  shouldPushTaskToPrimaryChat,
  pickPrimarySwarmModel,
  autoSwitchCockpitNickForTask,
  dispatchChatCore,
  registerIpc,
  createWindow,
  ensureOfficeView,
  autoLogin,
};
