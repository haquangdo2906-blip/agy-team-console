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
                { name: 'ipc-qa', nickId: 'codex-default', model: 'gpt-6.2-sol', mission: 'Kiểm thử cô lập profile và review diff tự động.' },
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
  officeView = new WebContentsView({
    webPreferences: {
      partition: 'persist:agent-office',
      preload: path.join(__dirname, 'office-preload.js'),
      additionalArguments: [`--agy-office-mouse=${mouseMode}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  officeView.setBackgroundColor('#0e0f12');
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
    const script = officePreload.buildOfficeInputBootstrapScript({ mouseMode: officeMouseMode() });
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
  if (!cur || !isOfficeOrigin(cur)) v.webContents.loadURL(office.URL);
  return true;
}

function hideOffice() {
  resetOfficeViewInput(true);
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
  return Boolean(byom && byom.ok && byom.accounts.some((a) => a.status === 'connected' && a.active !== false));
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

function registerIpc() {
  handleIpc('status:all', () => status.getAllStatus());

  handleIpc('models:load', async (_e, opts = {}) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const m = store.loadModels();
    const byom = safeOpts.byom || (await status.getByomAccounts());
    const available = store.availableModels(m.models, { gptConnected: gptConnected(byom) });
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
      } else if (nick && (nick.authMode === 'codex-default' || nick.authMode === 'codex-home')) {
        const cxRes = await status.getCodexStatus();
        if (cxRes && cxRes.ok === false) {
          throw new Error(cxRes.error || cxRes.login || 'Không kiểm tra được trạng thái Codex');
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
    const id = ensureSafeNickId(nickInput);
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const existing = saved.find((n) => n.id === id) || null;
    const payload = { ...nickInput, id };
    delete payload.profileDir;
    if (payload.authMode === 'codex-home' || payload.authMode === 'ag-adc' || payload.authMode === 'ag-profile') {
      payload.profileDir = createIsolatedNickProfileDir(id);
    }
    if (payload.authMode === 'byom-api') {
      if (payload.apiKey) {
        if (!payload.defaultModel || typeof payload.defaultModel !== 'string' || !payload.defaultModel.trim()) {
          throw new Error('Model ID không hợp lệ');
        }
        const providerId = payload.byomProviderId || id;
        const slug = String(payload.defaultModel)
          .split('/')
          .pop()
          .replace(/[^a-z0-9._-]/gi, '-')
          .replace(/^-+|-+$/g, '')
          .toLowerCase();
        if (!slug) throw new Error('Model ID không hợp lệ');
        const alias = `${id}-${slug}`.slice(0, 60).replace(/-+$/, '');
        const res = await accounts.addApiProvider({
          id: providerId,
          alias,
          preset: payload.preset || 'gemini',
          model: payload.defaultModel,
          apiKey: payload.apiKey,
        });
        if (!res.ok) throw new Error(res.output || 'Không thêm được API provider vào agy-byom');
        payload.byomProviderId = providerId;
        payload.modelIds = [
          `byom/${alias}`,
          `byom/${alias}-low`,
          `byom/${alias}-medium`,
          `byom/${alias}-high`,
          `byom/${alias}-xhigh`,
        ];
      } else if (existing) {
        payload.byomProviderId = existing.byomProviderId;
        payload.modelIds = existing.modelIds;
      } else {
        throw new Error('API key trống');
      }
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
      const rawId = typeof idOrObj === 'string' ? idOrObj : idOrObj && typeof idOrObj.id === 'string' ? idOrObj.id : '';
      const nickId = rawId.trim();
      if (!nickId) throw new Error('Nick ID không hợp lệ');
      const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
      const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
      let nick = catalog.find((n) => n.id === nickId) || saved.find((n) => n.id === nickId) || null;
      if (!nick && nickId === 'ag-default') nick = { id: 'ag-default', authMode: 'ag-default' };
      if (!nick && nickId === 'codex-default') nick = { id: 'codex-default', authMode: 'codex-default' };
      if (!nick && /^ag-ck-[a-z0-9_-]{1,34}$/.test(nickId)) {
        nick = { id: nickId, label: nickId, provider: 'antigravity', authMode: 'ag-profile', builtIn: true };
      }
      if (!nick && /^cx-ck-[a-z0-9_-]{1,34}$/.test(nickId)) {
        nick = { id: nickId, label: nickId, provider: 'codex', authMode: 'codex-home', builtIn: true };
      }
      if (!nick) throw new Error('Không tìm thấy hồ sơ nick.');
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

  handleIpc('tasks:list', () => store.loadTasks().map((t) => healTaskConversationPath(t)));
  handleIpc('tasks:save', (_e, rawT) =>
    withPoolLock(async () => {
      const t = healTaskConversationPath(rawT);
      if (t && t.id && !activePoolLocks.has(t.id)) {
        const prev = store.loadTasks().find((x) => x && x.id === t.id);
        if (prev && prev.status === 'running' && (!t.status || t.status === 'running')) {
          const savedNicks = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
          const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(savedNicks) : [];
          const nickById = new Map((Array.isArray(catalog) ? catalog : []).map((n) => [n.id, n]));
          for (const a of Array.isArray(prev.agents) ? prev.agents : []) {
            const n = a && a.nickId ? nickById.get(a.nickId) : null;
            if (n && n.authMode === 'byom-chatgpt' && n.byomAccountId) {
              activePoolLocks.set(prev.id, { byomAccountId: n.byomAccountId, title: prev.title, lockedAt: Date.now() });
              break;
            }
          }
        }
      }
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
    const byom = await status.getByomAccounts();
    const ids = new Set(store.availableModels(m.models, { gptConnected: gptConnected(byom) }).map((x) => x.id));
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
      const savedNicksSync = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
      // Reserve/check existing lock synchronously BEFORE the first await inside withPoolLock
      pruneStalePoolLocks(store.loadTasks());
      const m = store.loadModels();
      const byom = await status.getByomAccounts();
      const ids = new Set(store.availableModels(m.models, { gptConnected: gptConnected(byom) }).map((x) => x.id));
      const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(savedNicksSync) : null;
      const v = store.validateTask(normalized, ids, nicks);
      if (!v.ok) throw new Error(v.errors.join(' '));

      if (Array.isArray(nicks) && Array.isArray(normalized.agents)) {
        let poolNick = null;
        for (const a of normalized.agents) {
          if (!a || !a.nickId) continue;
          const found = nicks.find((n) => n.id === a.nickId);
          if (found && found.authMode === 'byom-chatgpt' && found.byomAccountId) {
            if (poolNick && poolNick.byomAccountId !== found.byomAccountId) {
              throw new Error('Không thể dùng 2 nick ChatGPT pool khác nhau trong cùng một lượt giao việc.');
            }
            poolNick = found;
          }
        }
        if (poolNick) {
          const conflict = findRunningByomPoolConflict(poolNick.byomAccountId, normalized.id, nicks);
          if (conflict) throw new Error(conflict);
          const prevLock = activePoolLocks.get(normalized.id) || null;
          activePoolLocks.set(normalized.id, {
            byomAccountId: poolNick.byomAccountId,
            title: normalized.title,
            lockedAt: Date.now(),
          });
          try {
            const useRes = await accounts.chatgptAction('use', poolNick.byomAccountId);
            if (!useRes || !useRes.ok) {
              throw new Error(`Không chuyển được nick ChatGPT "${poolNick.label || poolNick.id}": ${(useRes && useRes.output) || 'lỗi agy-byom'}`);
            }
            const verifyByom = await status.getByomAccounts();
            const confirmed =
              verifyByom &&
              verifyByom.ok &&
              Array.isArray(verifyByom.accounts) &&
              verifyByom.accounts.some(
                (acc) => acc.id === poolNick.byomAccountId && acc.active === true && (!acc.status || acc.status === 'connected')
              );
            if (!confirmed) {
              throw new Error(`Không xác nhận được nick ChatGPT "${poolNick.label || poolNick.id}" đang active trong agy-byom.`);
            }
          } catch (err) {
            if (prevLock) activePoolLocks.set(normalized.id, prevLock);
            else activePoolLocks.delete(normalized.id);
            throw err;
          }
        }
      }
      return {
        ok: true,
        prompt: prompt.buildTaskPrompt(normalized, store.FILES.models, nicks),
      };
    })
  );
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
  handleIpc('acct:openAntigravity', () => (typeof accounts.openAgentApp === 'function' ? accounts.openAgentApp() : accounts.openAntigravity()));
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
        const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
        const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
        nick = catalog.find((n) => n && n.id === nickId) || saved.find((n) => n && n.id === nickId) || null;
        if (!nick && /^ag-ck-[a-z0-9_-]{1,34}$/.test(nickId)) {
          nick = { id: nickId, label: nickId, provider: 'antigravity', authMode: 'ag-profile', builtIn: true };
        }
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
    withPoolLock(async () => {
      if (action === 'use' || action === 'disable' || action === 'logout') {
        const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
        const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
        if (action === 'use') {
          const conflict = findRunningByomPoolConflict(id, null, catalog);
          if (conflict) throw new Error(conflict);
        } else {
          pruneStalePoolLocks(store.loadTasks());
          for (const [, lockInfo] of activePoolLocks.entries()) {
            if (lockInfo.byomAccountId === id) {
              throw new Error(`Không thể ${action} nick ChatGPT đang chạy việc "${lockInfo.title || id}".`);
            }
          }
          const nickById = new Map((Array.isArray(catalog) ? catalog : []).map((n) => [n.id, n]));
          for (const task of store.loadTasks()) {
            if (!task || task.status !== 'running') continue;
            for (const a of Array.isArray(task.agents) ? task.agents : []) {
              const n = a && a.nickId ? nickById.get(a.nickId) : null;
              if (n && n.authMode === 'byom-chatgpt' && n.byomAccountId === id) {
                throw new Error(`Không thể ${action} nick ChatGPT đang chạy việc "${task.title || task.id}".`);
              }
            }
          }
        }
      }
      return accounts.chatgptAction(action, id);
    })
  );
  handleIpc('acct:addProvider', (_e, args) => accounts.addApiProvider(args));
  handleIpc('acct:presets', () => accounts.PRESETS);
  handleIpc('acct:loginGitHub', () => accounts.loginGitHub());
  handleIpc('acct:surfaceLogin', (_e, provider, surface, info) => accounts.surfaceLogin(provider, surface, info));

  handleIpc('office:status', async () => {
    const st = await office.status(officeFloor());
    return { ...st, mouseMode: officeMouseMode() };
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
    const byom = await status.getByomAccounts();
    result.models = m.models.length;
    result.availableModels = store.availableModels(m.models, { gptConnected: gptConnected(byom) }).length;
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

module.exports = { isOfficeOrigin, isTrustedIpcEvent, registerIpc, createWindow, ensureOfficeView, autoLogin };
