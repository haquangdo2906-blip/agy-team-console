'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, clipboard, shell } = require('electron');

const status = require('./lib/status');
const store = require('./lib/store');
const prompt = require('./lib/prompt');
const swarm = require('./lib/swarm');
const ag = require('./lib/antigravity');
const accounts = require('./lib/accounts');
const office = require('./lib/office');

let mainWin = null;
let officeView = null;
let autoLoginInFlight = false;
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

/** Embeds the office as a WebContentsView (the office sends X-Frame-Options: DENY, so no iframe). */
function ensureOfficeView() {
  if (officeView) return officeView;
  officeView = new WebContentsView({
    webPreferences: { partition: 'persist:agent-office', contextIsolation: true, nodeIntegration: false, sandbox: true },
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
  if (!mainWin.contentView.children.includes(v)) mainWin.contentView.addChildView(v);
  v.setBounds({ x, y, width, height });
  const cur = v.webContents.getURL();
  if (!cur || !isOfficeOrigin(cur)) v.webContents.loadURL(office.URL);
  return true;
}

function hideOffice() {
  if (officeView && mainWin && !mainWin.isDestroyed() && mainWin.contentView.children.includes(officeView)) {
    mainWin.contentView.removeChildView(officeView);
  }
  return true;
}

const SELFTEST = process.argv.includes('--selftest');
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
  handleIpc('nicks:save', async (_e, nickInput) => {
    if (!nickInput || typeof nickInput !== 'object') throw new Error('Dữ liệu nick không hợp lệ');
    const id = ensureSafeNickId(nickInput);
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const existing = saved.find((n) => n.id === id) || null;
    const payload = { ...nickInput, id };
    delete payload.profileDir;
    if (payload.authMode === 'codex-home' || payload.authMode === 'ag-adc') {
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
      const nickId = typeof idOrObj === 'string' ? idOrObj : idOrObj && typeof idOrObj.id === 'string' ? idOrObj.id : '';
      if (!nickId) throw new Error('Nick ID không hợp lệ');
      const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
      const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
      let nick = catalog.find((n) => n.id === nickId) || saved.find((n) => n.id === nickId) || null;
      if (!nick && nickId === 'ag-default') nick = { id: 'ag-default', authMode: 'ag-default' };
      if (!nick) throw new Error('Không tìm thấy hồ sơ nick.');
      if (nick.authMode === 'byom-chatgpt' && nick.byomAccountId) {
        const conflict = findRunningByomPoolConflict(nick.byomAccountId, null, catalog);
        if (conflict) throw new Error(conflict);
      }
      const r = await accounts.loginNick(nick);
      return { ok: Boolean(r && r.ok), hint: (r && r.hint) || '' };
    })
  );

  handleIpc('tasks:list', () => store.loadTasks());
  handleIpc('tasks:save', (_e, t) =>
    withPoolLock(async () => {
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
  handleIpc('tasks:validate', async (_e, t) => {
    const m = store.loadModels();
    const byom = await status.getByomAccounts();
    const ids = new Set(store.availableModels(m.models, { gptConnected: gptConnected(byom) }).map((x) => x.id));
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : null;
    return store.validateTask(store.normalizeTask(t), ids, nicks);
  });
  handleIpc('tasks:prompt', async (_e, t) => {
    const norm = store.normalizeTask(t);
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : null;
    return prompt.buildTaskPrompt(norm, store.FILES.models, nicks);
  });
  handleIpc('tasks:prepareDispatch', (_e, t) =>
    withPoolLock(async () => {
      const normalized = store.normalizeTask(t || {});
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
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'], defaultPath: current || undefined });
    return r.canceled ? null : r.filePaths[0] || null;
  });

  handleIpc('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  handleIpc('ag:info', async () => {
    const info = ag.getLsInfo();
    if (!info.available) return { ...info, connected: false };
    const p = await ag.ping();
    return { ...info, connected: p.ok, error: p.error || null };
  });
  handleIpc('ag:create', (_e, args) => ag.createConversation(args));
  handleIpc('ag:runState', (_e, id) => ag.getRunState(id));

  handleIpc('swarm:board', (_e, convId, since) => swarm.readBoard(swarm.DEFAULT_BRAIN_ROOT, convId, since || 0));
  handleIpc('swarm:members', (_e, convId) => swarm.readMembers(swarm.DEFAULT_BRAIN_ROOT, convId));
  handleIpc('swarm:sessions', () => swarm.listSwarmSessions());

  handleIpc('acct:loginChatGPT', () => accounts.loginChatGPT());
  handleIpc('acct:loginCodex', () => accounts.loginCodex());
  handleIpc('acct:openAntigravity', () => accounts.openAntigravity());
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

  handleIpc('office:status', () => office.status(officeFloor()));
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
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: true,
    ...(SELFTEST ? { x: 40, y: 40, skipTaskbar: true } : {}),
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
  win.on('closed', () => {
    if (mainWin === win) mainWin = null;
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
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
    fs.mkdirSync(outDir, { recursive: true });
    const steps = [
      ['board', 'window.__ui.setTheme("midnight","blue"); window.__ui.view("board")', 8000],
      ['task', 'window.__ui.openFirstTask()', 2000],
      ['accounts', 'window.__ui.view("accounts")', 2500],
      ['theme', 'window.__ui.view("board"); window.__ui.setTheme("forest","violet"); window.__ui.openThemePicker(true)', 1200],
      ['office', 'window.__ui.openThemePicker(false); window.__ui.setTheme("midnight","blue"); window.__ui.view("office")', 8000],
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
        // Capturing a WebGL view needs an on-screen surface: bring the window on screen for this step only.
        win.setPosition(40, 40);
      }
      const r = await win.webContents.executeJavaScript(`try { ${js}; 'ok' } catch (e) { 'ERR ' + e.message }`);
      result.console.push(`${name}: ${r}`);
      await delay(wait);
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
    registerIpc();
    const win = createWindow();
    if (SELFTEST) runSelftest(win);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    office.stop();
  });

  app.on('window-all-closed', () => {
    office.stop();
    if (process.platform !== 'darwin') app.quit();
  });
}

module.exports = { isOfficeOrigin, isTrustedIpcEvent, registerIpc, createWindow, ensureOfficeView, autoLogin };
